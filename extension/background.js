// Service worker: holds the settings and API key, and makes the model call for each check.
import { DEFAULTS, checkTone } from './core/check.js';

const prompt = fetch(chrome.runtime.getURL('core/prompt.txt')).then(res => res.text());

chrome.runtime.onInstalled.addListener(({ reason }) => {
  if (reason === 'install') chrome.runtime.openOptionsPage();
});
chrome.action.onClicked.addListener(() => chrome.runtime.openOptionsPage());

/** @returns {Promise<{flag: boolean, rewrite?: string} | {error: true, message?: string, detail?: string}>} */
async function check(text, context) {
  const settings = { ...DEFAULTS, ...(await chrome.storage.local.get(null)) };
  if (settings.paused) return { flag: false };
  if (settings.provider === 'gemini' && !settings.apiKey) {
    return { error: true, message: 'Anger Translator needs an API key: click its toolbar icon. Sent as written.' };
  }
  try {
    return await checkTone(settings, await prompt, text, context);
  } catch (err) {
    console.warn('Tone check failed:', err.message);
    return { error: true, detail: err.message };
  }
}

// Checks come from content.js on Slack tabs and from the options page's Test button.
chrome.runtime.onMessage.addListener(({ text, context }, _sender, sendResponse) => {
  check(text, context).then(sendResponse);
  return true;
});
