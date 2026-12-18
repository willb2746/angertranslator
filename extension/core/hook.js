// Runs inside Slack's web client, in the page's own JS world. Holds Enter / Send on a message
// composer until the draft's tone has been judged, then either sends it or swaps in the rewrite.
//
// The judging happens elsewhere. This file only needs its host to provide:
//   window.__angerTranslatorCheck(json)   called with '{"id", "text", "context"}' per check
// and to answer through:
//   window.__angerTranslator.ack(id)              "a live checker has this", within ACK_MS
//   window.__angerTranslator.resolve({ id, … })   the verdict: { flag, rewrite } or { error, message }
// The desktop agent does that over the DevTools protocol, the extension through page-bridge.js.
(() => {
  if (location.hostname !== 'app.slack.com') return;
  window.__angerTranslator?.destroy();

  const ACK_MS = 500; // a live checker acknowledges well inside this
  const VERDICT_MS = 8000; // fallback when the verdict never arrives
  // Slack sends on Enter and on Cmd+Enter (Ctrl+Enter off the Mac).
  const SHORT_KEY = /Mac|iPhone|iPad/.test(navigator.platform) ? 'metaKey' : 'ctrlKey';
  const OTHER_KEY = SHORT_KEY === 'metaKey' ? 'ctrlKey' : 'metaKey';
  const SEND_BUTTONS = '[data-qa="texty_send_button"], [data-qa="texty_send_options_button"]';
  // First suggestion is "pseudo-selected" until the arrow keys or the mouse pick one.
  const HIGHLIGHTED_SUGGESTION =
    '.c-texty_autocomplete__result--selected, .c-texty_autocomplete__result--pseudo-selected';

  const MESSAGE = '[data-qa="message_container"]';
  const CONTEXT_MESSAGES = 8;
  const CONTEXT_CHARS = 500;

  const approved = new WeakMap(); // editor -> Set of draft texts that send without another check
  const checking = new WeakSet(); // editors with a check in flight
  const replayed = new WeakSet(); // events this script dispatched itself
  const pending = new Map(); // check id -> { ack, finish }
  let seq = 0;
  // Set when the checker stops answering: stand aside until the hook is injected afresh.
  let dormant = false;
  let pill = null;

  const sheet = new CSSStyleSheet();
  sheet.replaceSync(`
    .anger-translator-pill { position: fixed; z-index: 10000; display: flex; align-items: center; gap: 8px;
      padding: 5px 11px; border-radius: 8px; font: 13px/1.4 Slack-Lato, system-ui, sans-serif;
      color: #fff; background: #1d1c1d; box-shadow: 0 2px 10px rgba(0, 0, 0, .3); }
    .anger-translator-pill button { all: unset; cursor: pointer; font-weight: 700; text-decoration: underline; }
    .anger-translator-spinner { width: 10px; height: 10px; border: 2px solid rgba(255, 255, 255, .35);
      border-top-color: #fff; border-radius: 50%; animation: anger-translator-spin .7s linear infinite; }
    @keyframes anger-translator-spin { to { transform: rotate(360deg); } }
  `);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];

  function hidePill() {
    pill?.remove();
    pill = null;
  }

  /** Shows the one status pill just above `editor`'s composer. */
  function showPill(editor, message, { busy = false, action, ttl } = {}) {
    hidePill();
    const el = document.createElement('div');
    el.className = 'anger-translator-pill';
    el.setAttribute('role', 'status');
    if (busy) el.append(Object.assign(document.createElement('span'), { className: 'anger-translator-spinner' }));
    el.append(message);
    if (action) {
      const button = document.createElement('button');
      button.textContent = action.label;
      button.addEventListener('click', action.run);
      el.append(button);
    }
    // Keep the caret in the composer when the pill is clicked.
    el.addEventListener('mousedown', event => event.preventDefault());
    document.body.append(el);

    const anchor = editor.closest('.c-wysiwyg_container') ?? editor;
    const place = () => {
      if (!anchor.isConnected) return hidePill();
      const box = anchor.getBoundingClientRect();
      el.style.left = `${box.left}px`;
      el.style.top = `${box.top - el.offsetHeight - 6}px`;
    };
    const observer = new ResizeObserver(place);
    observer.observe(anchor);
    addEventListener('resize', place);
    const timer = ttl && setTimeout(hidePill, ttl);
    pill = {
      remove() {
        observer.disconnect();
        removeEventListener('resize', place);
        clearTimeout(timer);
        el.remove();
      },
    };
    place();
  }

  /**
   * The draft as plain text. Entities become ⟦n label⟧ tokens indexing `entities`, so a rewrite
   * can carry them over intact: @mentions and the like are text ops with an object-valued
   * attribute (`slackmention`), emoji are embed ops (`{ slackemoji: { text } }`).
   */
  function readDraft(quill) {
    const { ops } = quill.getContents();
    const entities = [];
    let text = '';
    for (const op of ops) {
      const embed = typeof op.insert !== 'string';
      if (!embed && !Object.values(op.attributes ?? {}).some(v => v && typeof v === 'object')) {
        text += op.insert;
        continue;
      }
      const label = embed ? (Object.values(op.insert)[0]?.text ?? '') : op.insert;
      text += `⟦${entities.push(op) - 1}${label ? ` ${label}` : ''}⟧`;
    }
    return { ops, entities, text: text.replace(/\n$/, '') };
  }

  /**
   * The last few messages on screen above `editor`'s composer (channel, DM, or thread), oldest
   * first, so the draft can be judged as a reply. Consecutive messages from one person carry
   * the sender only on the first row.
   */
  function recentMessages(editor) {
    let pane = editor.parentElement;
    while (pane && !pane.querySelector(MESSAGE)) pane = pane.parentElement;
    if (!pane) return [];
    let me;
    try {
      me = JSON.parse(localStorage.localConfig_v2).teams[location.pathname.split('/')[2]].user_id;
    } catch {}
    const messages = [];
    let sender;
    for (const row of pane.querySelectorAll(MESSAGE)) {
      const name = row.querySelector('[data-qa="message_sender_name"]');
      if (name) sender = { name: name.textContent, me: name.dataset.messageSender === me };
      const text = row.querySelector('[data-qa="message-text"]')?.innerText.trim();
      if (sender && text) messages.push({ ...sender, text: text.slice(0, CONTEXT_CHARS) });
    }
    return messages.slice(-CONTEXT_MESSAGES);
  }

  function writeDraft(quill, ops) {
    quill.setContents(ops, 'user');
    quill.setSelection(quill.getLength() - 1, 0);
  }

  function rewriteOps(rewrite, entities) {
    const ops = [];
    for (const [i, part] of rewrite.split(/⟦(\d+)[^⟧]*⟧/).entries()) {
      if (i % 2) entities[part] && ops.push(entities[part]);
      else if (part) ops.push({ insert: part });
    }
    ops.push({ insert: '\n' });
    return ops;
  }

  function block(event) {
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  /** Cancels `event` and checks the draft; `replay` re-issues the event once the draft is cleared to send. */
  function hold(event, editor, quill, replay) {
    if (checking.has(editor)) return block(event);
    const draft = readDraft(quill);
    if (!draft.text.trim()) return;
    if (approved.get(editor)?.has(draft.text)) {
      approved.delete(editor);
      return hidePill();
    }
    block(event);

    const id = ++seq;
    let timer;
    const finish = verdict => {
      clearTimeout(timer);
      pending.delete(id);
      checking.delete(editor);
      // Edited or navigated away during the check: drop the verdict, the next Enter rechecks.
      if (!editor.isConnected || readDraft(quill).text !== draft.text) return hidePill();
      if (!verdict.flag) {
        if (verdict.error) showPill(editor, verdict.message ?? 'Tone check unavailable. Sent as written.', { ttl: 5000 });
        else hidePill();
        return replay();
      }
      writeDraft(quill, rewriteOps(verdict.rewrite, draft.entities));
      // The author keeps the last word: the original also sends unchecked if they restore it.
      approved.set(editor, new Set([readDraft(quill).text, draft.text]));
      showPill(editor, 'Anger translated. Press Enter to send.', {
        ttl: 20_000,
        action: {
          label: 'Undo',
          run() {
            writeDraft(quill, draft.ops);
            showPill(editor, 'Your original is back. Press Enter to send it as written.', { ttl: 6000 });
          },
        },
      });
    };
    const offline = () => {
      dormant = true;
      finish({ error: true });
    };

    checking.add(editor);
    showPill(editor, 'Checking tone…', { busy: true });
    pending.set(id, {
      finish,
      ack() {
        clearTimeout(timer);
        timer = setTimeout(finish, VERDICT_MS, { error: true });
      },
    });
    timer = setTimeout(offline, ACK_MS);
    try {
      window.__angerTranslatorCheck(JSON.stringify({ id, text: draft.text, context: recentMessages(editor) }));
    } catch {
      offline();
    }
  }

  function onKeydown(event) {
    if (dormant || replayed.has(event)) return;
    if (event.key !== 'Enter' || event.shiftKey || event.altKey || event[OTHER_KEY] || event.isComposing) return;
    const editor = event.target.closest?.('.ql-editor');
    const quill = editor?.parentElement.__quill;
    if (!quill) return;
    // With a suggestion highlighted, plain Enter picks that @mention / emoji / command instead
    // of sending. Everywhere else, lists and code blocks included, Enter sends.
    if (!event[SHORT_KEY] && document.querySelector(HIGHLIGHTED_SUGGESTION)) return;
    hold(event, editor, quill, () => {
      const replay = new KeyboardEvent('keydown', {
        key: 'Enter',
        code: 'Enter',
        keyCode: 13,
        which: 13,
        [SHORT_KEY]: event[SHORT_KEY],
        bubbles: true,
        cancelable: true,
      });
      replayed.add(replay);
      editor.dispatchEvent(replay);
    });
  }

  function onClick(event) {
    if (dormant || replayed.has(event)) return;
    const button = event.target.closest?.(SEND_BUTTONS);
    if (!button || button.getAttribute('aria-disabled') === 'true') return;
    const editor = button.closest('.c-wysiwyg_container')?.querySelector('.ql-editor');
    const quill = editor?.parentElement.__quill;
    if (!quill) return;
    hold(event, editor, quill, () => {
      const replay = new MouseEvent('click', { bubbles: true, cancelable: true });
      replayed.add(replay);
      button.dispatchEvent(replay);
    });
  }

  addEventListener('keydown', onKeydown, true);
  addEventListener('click', onClick, true);

  window.__angerTranslator = {
    ack: id => pending.get(id)?.ack(),
    resolve: ({ id, ...verdict }) => pending.get(id)?.finish(verdict),
    destroy() {
      removeEventListener('keydown', onKeydown, true);
      removeEventListener('click', onClick, true);
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter(s => s !== sheet);
      hidePill();
    },
  };
})();
