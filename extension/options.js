import { DEFAULTS } from './core/check.js';

const form = document.getElementById('settings');
const status = document.getElementById('status');
const result = document.getElementById('result');
const { provider, baseUrl, apiKey, model, emojiPercent, extraInstructions, paused } = form.elements;

function showProviderFields() {
  for (const el of document.querySelectorAll('[data-for]')) el.hidden = el.dataset.for !== provider.value;
}

const saved = { ...DEFAULTS, ...(await chrome.storage.local.get(null)) };
provider.value = saved.provider;
baseUrl.value = saved.baseUrl;
apiKey.value = saved.apiKey;
model.value = saved.model;
emojiPercent.value = Math.round(saved.emojiChance * 100);
extraInstructions.value = saved.extraInstructions;
paused.checked = Boolean(saved.paused);
showProviderFields();

provider.addEventListener('change', () => {
  showProviderFields();
  // Each provider names its models differently, so don't carry one over to the other.
  model.value = provider.value === 'gemini' ? DEFAULTS.model : '';
});

form.addEventListener('submit', async event => {
  event.preventDefault();
  status.textContent = '';
  if (provider.value === 'openai') {
    let origin;
    try {
      origin = new URL(baseUrl.value.trim()).origin;
    } catch {
      status.textContent = 'Enter the API base URL, e.g. https://api.openai.com/v1';
      return;
    }
    // The extension may only call hosts the user has approved; this prompts once per host.
    if (!(await chrome.permissions.request({ origins: [`${origin}/*`] }))) {
      status.textContent = `Not saved: Chrome was not allowed to reach ${origin}.`;
      return;
    }
  }
  await chrome.storage.local.set({
    provider: provider.value,
    baseUrl: baseUrl.value.trim(),
    apiKey: apiKey.value.trim(),
    model: model.value.trim(),
    emojiChance: Math.min(100, Math.max(0, Number(emojiPercent.value) || 0)) / 100,
    extraInstructions: extraInstructions.value,
    paused: paused.checked,
  });
  status.textContent = 'Saved. Open Slack tabs pick this up on the next message.';
});

document.getElementById('test').addEventListener('click', async () => {
  result.textContent = 'Checking…';
  const verdict = await chrome.runtime.sendMessage({ text: document.getElementById('draft').value, context: [] });
  if (verdict.error) result.textContent = verdict.detail ? `Could not check: ${verdict.detail}` : 'Add an API key above and click Save first.';
  else if (verdict.flag) result.textContent = `Would be rewritten to:\n${verdict.rewrite}`;
  else result.textContent = paused.checked ? 'Checking is paused: this would send as written.' : 'Fine as written: this would send unchanged.';
});
