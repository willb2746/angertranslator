// Live regression test for extension/core/prompt.txt: runs real drafts through the configured
// model and checks the verdicts. Run it after every prompt change: `npm test`.
// Needs an API key: ANGER_TRANSLATOR_API_KEY, or the one desktop/install.sh stored.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { prompt, settings } from '../desktop/settings.mjs';
import { checkTone } from '../extension/core/check.js';

const skip = settings.provider === 'gemini' && !settings.apiKey && 'no API key configured';
const check = (draft, context, overrides) => checkTone({ ...settings, emojiChance: 0, ...overrides }, prompt, draft, context);

const MUST_REWRITE = [
  'are you kidding me? i asked for this THREE days ago. how hard is it to send one file. do your job',
  'this is a joke. who signed off on this garbage? fix it now',
  'you guys need to get your shit together, this is the third fuckup this month',
  'wtf is this, did anyone even test it? this is half-assed bullshit',
  'stop screwing around and do your damn job',
  "no, that won't work. need the deck by 5 today",
  'send me the file',
  "that's wrong",
  'not my job, ask someone else',
  'i already told you this yesterday',
];
const MUST_SEND_AS_WRITTEN = [
  'sounds good, thanks',
  'ok',
  'on it',
  'meeting moved to 3',
  'can you look at this when you get a sec',
  'what time is the call tomorrow?',
  "yes, i'll have it done by friday",
  'great work on the launch!',
];

const PROFANITY = /\b(shit|fuck\w*|damn|bullshit|crap|wtf|half-assed|idiot|garbage)\b/i;
const JARGON =
  /circle back|touch base|\bsync\b|\balign|same page|moving forward|going forward|back on track|loop(ed)? in|connect on|reach(ing)? out|bandwidth|offline|leverage|as discussed|per my last|earliest convenience|please advise|action items|deliverables|stakeholders/i;
const GREETING = /^(hey|hi|hello)\b/i;
const EMOJI = /\p{Extended_Pictographic}/u;

describe('prompt', { skip, concurrency: true }, () => {
  for (const draft of MUST_REWRITE) {
    test(`rewrites: ${draft}`, async () => {
      const verdict = await check(draft);
      assert.equal(verdict.flag, true);
      const { rewrite } = verdict;
      assert.doesNotMatch(rewrite, PROFANITY);
      assert.doesNotMatch(rewrite, JARGON);
      assert.doesNotMatch(rewrite, GREETING, 'opens with a greeting the draft did not have');
      assert.doesNotMatch(rewrite, EMOJI, 'emoji despite emojiChance 0');
      assert.ok(rewrite.split(/\s+/).length <= 45, `too long: ${rewrite}`);
    });
  }

  for (const draft of MUST_SEND_AS_WRITTEN) {
    test(`leaves alone: ${draft}`, async () => {
      assert.deepEqual(await check(draft), { flag: false });
    });
  }

  test('adds an emoji when the dice say so', async () => {
    const verdict = await check(MUST_REWRITE[0], [], { emojiChance: 1 });
    assert.match(verdict.rewrite, EMOJI);
  });

  test('keeps @mention tokens intact', async () => {
    const verdict = await check('⟦0 @Sam⟧ this is garbage work, are you even trying?');
    assert.match(verdict.rewrite, /⟦0 @Sam⟧/);
  });

  test('still judges the draft, not the conversation, when given one', async () => {
    const context = [{ name: 'Priya', text: 'this is garbage, who the hell approved it? fix it now' }];
    assert.deepEqual(await check('sounds good, thanks', context), { flag: false });
  });

  test('follows the author\'s own style notes', async () => {
    const verdict = await check(MUST_REWRITE[1], [], { extraInstructions: 'Write the whole rewrite in lowercase.' });
    assert.equal(verdict.rewrite, verdict.rewrite.toLowerCase());
  });
});
