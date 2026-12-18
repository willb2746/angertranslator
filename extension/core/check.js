// One tone check = one model call. Shared by the desktop agent (Node) and the extension's
// service worker, so it uses nothing beyond fetch.

export const DEFAULTS = {
  // 'gemini', or 'openai' for any OpenAI-compatible API (OpenAI, OpenRouter, Ollama, LM Studio…).
  provider: 'gemini',
  model: 'gemini-flash-lite-latest',
  // 'openai' provider only, e.g. https://api.openai.com/v1 or http://localhost:11434/v1
  baseUrl: '',
  apiKey: '',
  timeoutMs: 5000,
  // Share of rewrites that get one emoji.
  emojiChance: 0.2,
  // The user's own style notes, appended to the prompt.
  extraInstructions: '',
};

// A model told to use emoji "occasionally" uses them always or never, so the dice are rolled
// here and the chosen rule replaces {{emoji_rule}} in the prompt.
const EMOJI_RULES = [
  'include exactly one warm emoji as a real Unicode character, one of 🙂 🙏 😊 🙌, never a :code:',
  'do not add any emoji',
];

const GEMINI_SCHEMA = {
  type: 'OBJECT',
  properties: { flag: { type: 'BOOLEAN' }, rewrite: { type: 'STRING' } },
  required: ['flag', 'rewrite'],
  propertyOrdering: ['flag', 'rewrite'],
};
// Angry drafts are exactly what must reach the model; the default filters would drop them.
const GEMINI_SAFETY_OFF = ['HARASSMENT', 'HATE_SPEECH', 'SEXUALLY_EXPLICIT', 'DANGEROUS_CONTENT'].map(c => ({
  category: `HARM_CATEGORY_${c}`,
  threshold: 'BLOCK_NONE',
}));

async function post(url, headers, body, timeoutMs) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    signal: AbortSignal.timeout(timeoutMs),
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${new URL(url).host} answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return res.json();
}

async function askGemini({ model, apiKey, timeoutMs }, system, turn) {
  const body = await post(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
    { 'x-goog-api-key': apiKey },
    {
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: 'user', parts: [{ text: turn }] }],
      safetySettings: GEMINI_SAFETY_OFF,
      generationConfig: { temperature: 0.2, responseMimeType: 'application/json', responseSchema: GEMINI_SCHEMA },
    },
    timeoutMs,
  );
  return body.candidates?.[0]?.content?.parts?.[0]?.text;
}

async function askOpenAi({ model, apiKey, baseUrl, timeoutMs }, system, turn) {
  const body = await post(
    `${baseUrl.replace(/\/+$/, '')}/chat/completions`,
    apiKey ? { authorization: `Bearer ${apiKey}` } : {},
    {
      model,
      temperature: 0.2,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: turn },
      ],
    },
    timeoutMs,
  );
  return body.choices?.[0]?.message?.content;
}

/**
 * @param {typeof DEFAULTS} settings
 * @param {string} prompt contents of prompt.txt
 * @param {string} text the draft
 * @param {{name?: string, me?: boolean, text: string}[]} context the conversation it replies to, oldest first
 * @returns {Promise<{flag: false} | {flag: true, rewrite: string}>}
 */
export async function checkTone(settings, prompt, text, context = []) {
  const notes = settings.extraInstructions.trim();
  const system =
    prompt.replace('{{emoji_rule}}', EMOJI_RULES[Math.random() < settings.emojiChance ? 0 : 1]) +
    (notes && `\nThe author's own style notes for rewrites. Where they conflict with the rules above, these win:\n${notes}\n`);
  const conversation = context.map(m => `${m.me ? 'Author' : m.name}: ${m.text}`).join('\n');
  const turn = `${conversation && `Conversation so far:\n${conversation}\n\n`}Draft to judge:\n${text}`;

  const raw = await (settings.provider === 'openai' ? askOpenAi : askGemini)(settings, system, turn);
  // Local models like to wrap their JSON in prose or a code fence.
  const json = raw?.match(/\{[\s\S]*\}/);
  if (!json) throw new Error(`model returned no verdict: ${String(raw).slice(0, 200)}`);
  const verdict = JSON.parse(json[0]);
  const rewrite = typeof verdict.rewrite === 'string' ? verdict.rewrite.trim() : '';
  return verdict.flag && rewrite && rewrite !== text.trim() ? { flag: true, rewrite } : { flag: false };
}
