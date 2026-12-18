// Runs in the page's own JS world, ahead of core/hook.js, which has to live there to reach
// Slack's editor objects. Relays the hook's check requests to content.js (extension world,
// where chrome.* exists) and the answers back.
(() => {
  const TAG = 'anger-translator';
  window.__angerTranslatorCheck = payload => window.postMessage({ [TAG]: 'check', payload }, location.origin);
  addEventListener('message', event => {
    if (event.source !== window || event.origin !== location.origin) return;
    const { [TAG]: kind, value } = event.data ?? {};
    if (kind === 'ack') window.__angerTranslator?.ack(value);
    else if (kind === 'verdict') window.__angerTranslator?.resolve(value);
  });
})();
