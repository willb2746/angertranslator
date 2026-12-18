// Extension-world half of the bridge: passes each check from the page to the service worker.
const TAG = 'anger-translator';

addEventListener('message', async event => {
  if (event.source !== window || event.origin !== location.origin || event.data?.[TAG] !== 'check') return;
  const { id, text, context } = JSON.parse(event.data.payload);
  const reply = (kind, value) => window.postMessage({ [TAG]: kind, value }, location.origin);

  let verdict;
  try {
    verdict = chrome.runtime.sendMessage({ text, context });
  } catch {
    // The extension was reloaded or removed under this tab. No ack: the hook notices within
    // half a second, sends the draft as written, and stands aside until the tab is reloaded.
    return;
  }
  reply('ack', id);
  reply('verdict', { id, ...(await verdict.catch(() => ({ error: true }))) });
});
