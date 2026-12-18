// Offline tests for extension/core/check.js: what is sent to the model and how its answer is read.
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { DEFAULTS, checkTone } from '../extension/core/check.js';

const PROMPT = 'Judge the draft.\n- {{emoji_rule}}\nReturn JSON.\n';
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** Swaps fetch for a model that answers `reply`; returns the requests it receives. */
function fakeModel(reply, status = 200) {
  const requests = [];
  globalThis.fetch = async (url, init) => {
    requests.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    return new Response(JSON.stringify(reply), { status });
  };
  return requests;
}
const gemini = text => ({ candidates: [{ content: { parts: [{ text }] } }] });
const openai = content => ({ choices: [{ message: { content } }] });
const verdict = (flag, rewrite) => JSON.stringify({ flag, rewrite });

test('Gemini: sends the conversation, then the draft, and returns the rewrite', async () => {
  const requests = fakeModel(gemini(verdict(true, ' Could you send it today? ')));
  const context = [
    { name: 'Sam', text: 'I can send it tomorrow' },
    { me: true, text: 'hmm' },
  ];
  const result = await checkTone({ ...DEFAULTS, apiKey: 'k' }, PROMPT, 'not good enough', context);

  assert.deepEqual(result, { flag: true, rewrite: 'Could you send it today?' });
  const [{ url, headers, body }] = requests;
  assert.match(url, /generativelanguage\.googleapis\.com.*gemini-flash-lite-latest:generateContent$/);
  assert.equal(headers['x-goog-api-key'], 'k');
  assert.equal(
    body.contents[0].parts[0].text,
    'Conversation so far:\nSam: I can send it tomorrow\nAuthor: hmm\n\nDraft to judge:\nnot good enough',
  );
});

test('a draft with no conversation is sent on its own', async () => {
  const requests = fakeModel(gemini(verdict(false, '')));
  assert.deepEqual(await checkTone(DEFAULTS, PROMPT, 'ok'), { flag: false });
  assert.equal(requests[0].body.contents[0].parts[0].text, 'Draft to judge:\nok');
});

test('OpenAI-compatible: posts to the base URL and reads JSON wrapped in a code fence', async () => {
  const requests = fakeModel(openai('```json\n{"flag": true, "rewrite": "Could you take another look?"}\n```'));
  const settings = { ...DEFAULTS, provider: 'openai', baseUrl: 'http://localhost:11434/v1/', model: 'llama3', apiKey: '' };
  const result = await checkTone(settings, PROMPT, "that's wrong");

  assert.deepEqual(result, { flag: true, rewrite: 'Could you take another look?' });
  const [{ url, headers, body }] = requests;
  assert.equal(url, 'http://localhost:11434/v1/chat/completions');
  assert.equal(headers.authorization, undefined, 'no bearer header for a keyless local server');
  assert.equal(body.model, 'llama3');
  assert.equal(body.messages[1].content, "Draft to judge:\nthat's wrong");
});

test('OpenAI-compatible: sends the key as a bearer token', async () => {
  const requests = fakeModel(openai(verdict(false, '')));
  await checkTone({ ...DEFAULTS, provider: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-1' }, PROMPT, 'ok');
  assert.equal(requests[0].headers.authorization, 'Bearer sk-1');
});

test('a "rewrite" that changes nothing, or is empty, means send as written', async () => {
  fakeModel(gemini(verdict(true, 'send me the file')));
  assert.deepEqual(await checkTone(DEFAULTS, PROMPT, 'send me the file '), { flag: false });
  fakeModel(gemini(verdict(true, '  ')));
  assert.deepEqual(await checkTone(DEFAULTS, PROMPT, 'send me the file'), { flag: false });
});

test('the emoji rule follows emojiChance, and style notes are appended', async () => {
  const requests = fakeModel(gemini(verdict(false, '')));
  await checkTone({ ...DEFAULTS, emojiChance: 1, extraInstructions: ' all lowercase ' }, PROMPT, 'ok');
  await checkTone({ ...DEFAULTS, emojiChance: 0 }, PROMPT, 'ok');
  const [always, never] = requests.map(r => r.body.systemInstruction.parts[0].text);

  assert.match(always, /- include exactly one warm emoji/);
  assert.match(always, /style notes[^\n]*\nall lowercase\n$/);
  assert.match(never, /- do not add any emoji/);
  assert.doesNotMatch(never, /style notes|\{\{/);
});

test('a failed or empty model answer throws, so the caller can send the draft as written', async () => {
  fakeModel({ error: { message: 'API key not valid' } }, 400);
  await assert.rejects(checkTone(DEFAULTS, PROMPT, 'ok'), /answered 400.*API key not valid/);
  fakeModel({ candidates: [] });
  await assert.rejects(checkTone(DEFAULTS, PROMPT, 'ok'), /no verdict/);
});
