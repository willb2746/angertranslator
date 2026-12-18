#!/usr/bin/env node
// Anger Translator desktop agent (macOS). Keeps Slack.app running on a dedicated profile with a
// local DevTools port, injects the compose-box hook into Slack's main window, and answers its
// tone checks.
//
//   node agent.mjs                                  run the agent (install.sh sets this up)
//   node agent.mjs check "<draft>" ['<context>']    one check; context is JSON like
//                                                   [{"name":"Sam","text":"…"},{"me":true,"text":"…"}]
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { checkTone } from '../extension/core/check.js';
import { HOME_DIR, hook, prompt, settings } from './settings.mjs';

const SLACK_APP = ['/Applications/Slack.app', join(homedir(), 'Applications/Slack.app')].find(existsSync);
const SLACK_BIN = `${SLACK_APP}/Contents/MacOS/Slack`;
// Slack refuses a debugging port on its default profile, so the hooked Slack lives in its own.
const PROFILE = join(HOME_DIR, 'slack-profile');
const PORT_FLAG = `--remote-debugging-port=${settings.port}`;
const BINDING = '__angerTranslatorCheck';
const CLIENT_URL = 'https://app.slack.com/client';
const NO_KEY = settings.provider === 'gemini' && !settings.apiKey;

const log = (...args) => console.log(new Date().toISOString(), ...args);

function connect(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const pending = new Map();
    const listeners = new Map();
    let seq = 0;
    const cdp = {
      send(method, params = {}, sessionId) {
        const id = ++seq;
        ws.send(JSON.stringify({ id, method, params, sessionId }));
        return new Promise((res, rej) => pending.set(id, { res, rej, method }));
      },
      on(method, fn) {
        listeners.set(method, fn);
      },
      closed: new Promise(res => ws.addEventListener('close', res)),
    };
    ws.addEventListener('open', () => resolve(cdp));
    ws.addEventListener('error', () => reject(new Error('DevTools socket error')));
    ws.addEventListener('close', () => {
      for (const p of pending.values()) p.rej(new Error(`${p.method}: DevTools socket closed`));
      pending.clear();
    });
    ws.addEventListener('message', ({ data }) => {
      const msg = JSON.parse(data);
      if (!msg.id) return listeners.get(msg.method)?.(msg.params, msg.sessionId);
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) p.rej(new Error(`${p.method}: ${msg.error.message}`));
      else p.res(msg.result);
    });
  });
}

/** Serves tone checks for Slack's main window until the DevTools socket closes (Slack quit). */
async function serve(url) {
  const cdp = await connect(url);
  log('connected to Slack');
  const call = (sessionId, fn, arg) =>
    cdp.send('Runtime.evaluate', { expression: `window.__angerTranslator?.${fn}(${JSON.stringify(arg)})` }, sessionId);

  // Only the main client page is ever attached to. Browser-wide auto-attach makes Chromium hold
  // every window.open() for a debugger, which freezes Slack as soon as it opens a child window
  // (huddles, pop-out channels).
  const hooked = new Set();
  const consider = async ({ targetInfo: { targetId, type, url } }) => {
    if (type !== 'page' || !url.startsWith(CLIENT_URL) || hooked.has(targetId)) return;
    hooked.add(targetId);
    try {
      const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
      await cdp.send('Runtime.addBinding', { name: BINDING }, sessionId);
      await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: hook }, sessionId);
      await cdp.send('Runtime.evaluate', { expression: hook }, sessionId);
      log('hooked', url.slice(0, 80));
    } catch (err) {
      hooked.delete(targetId);
      log('hook failed:', err.message);
    }
  };
  cdp.on('Target.targetCreated', consider);
  cdp.on('Target.targetInfoChanged', consider);
  cdp.on('Target.targetDestroyed', ({ targetId }) => hooked.delete(targetId));

  cdp.on('Runtime.bindingCalled', async ({ name, payload }, sessionId) => {
    if (name !== BINDING) return;
    const { id, text, context } = JSON.parse(payload);
    const started = Date.now();
    let verdict;
    try {
      // The ack tells the page a live agent owns this check; without it the page sends at once.
      await call(sessionId, 'ack', id);
      if (NO_KEY) throw new Error('no API key');
      verdict = await checkTone(settings, prompt, text, context);
      // Never log message text: only sizes, timing and the outcome.
      log(
        `checked ${text.length} chars (+${context.length} context) in ${Date.now() - started}ms: ${verdict.flag ? 'rewritten' : 'ok'}`,
      );
    } catch (err) {
      verdict = { error: true };
      if (NO_KEY) verdict.message = 'Anger Translator has no API key: run install.sh again. Sent as written.';
      log('check failed:', err.message);
    }
    call(sessionId, 'resolve', { id, ...verdict }).catch(err => log('deliver failed:', err.message));
  });

  await cdp.send('Target.setDiscoverTargets', { discover: true });
  await cdp.closed;
  log('Slack disconnected');
}

async function debuggerUrl() {
  try {
    const res = await fetch(`http://127.0.0.1:${settings.port}/json/version`, { signal: AbortSignal.timeout(1000) });
    const info = await res.json();
    return info['User-Agent']?.includes('Slack/') ? info.webSocketDebuggerUrl : null;
  } catch {
    return null;
  }
}

/** Slack's main process, or null when Slack is not running. */
function slackMain() {
  const escaped = SLACK_BIN.replaceAll('.', '\\.');
  const match = execFileSync('ps', ['-axo', 'pid=,args='], { encoding: 'utf8' }).match(
    new RegExp(`^\\s*(\\d+) ${escaped}( .*)?$`, 'm'),
  );
  return match && { pid: Number(match[1]), hooked: (match[2] ?? '').includes(PORT_FLAG) };
}

async function waitFor(predicate, timeoutMs) {
  for (const deadline = Date.now() + timeoutMs; Date.now() < deadline; await sleep(250)) {
    if (await predicate()) return true;
  }
  return false;
}

// Set once Slack rejects the hooked launch (e.g. a Slack update tightens its flag policy), so
// the user keeps a working, unguarded Slack instead of a relaunch loop.
let gaveUp = false;

/** Relaunches a Slack that was opened normally (Dock, login item) with the DevTools port. */
async function takeOver() {
  const slack = slackMain();
  if (!slack || slack.hooked || gaveUp) return;
  // A call holds a power assertion; restarting Slack would drop it. Retry on the next tick.
  if (/\(Slack/.test(execFileSync('pmset', ['-g', 'assertions'], { encoding: 'utf8' }))) return;

  log('relaunching Slack with the hook');
  process.kill(slack.pid, 'SIGTERM');
  if (!(await waitFor(() => !slackMain(), 15_000))) return log('Slack did not quit; will retry');
  execFileSync('open', ['-a', SLACK_APP, '--args', PORT_FLAG, `--user-data-dir=${PROFILE}`]);
  if (await waitFor(debuggerUrl, 20_000)) return;

  gaveUp = true;
  log('Slack rejected the hooked launch; leaving it unguarded');
  if (!slackMain()) execFileSync('open', ['-a', SLACK_APP]);
  execFileSync('osascript', [
    '-e',
    'display notification "Slack would not start with the hook. Messages are NOT being checked." with title "Anger Translator"',
  ]);
}

if (process.argv[2] === 'check') {
  const started = Date.now();
  const verdict = await checkTone(settings, prompt, process.argv[3], JSON.parse(process.argv[4] ?? '[]'));
  console.log(verdict, `${Date.now() - started}ms`);
} else if (!SLACK_APP) {
  log('Slack.app not found in /Applications or ~/Applications');
  process.exit(1);
} else {
  if (NO_KEY) log('no API key in the Keychain: messages will send unchecked until install.sh is run again');
  for (;;) {
    try {
      const url = await debuggerUrl();
      if (url) await serve(url);
      else await takeOver();
    } catch (err) {
      log('error:', err.message);
    }
    await sleep(2000);
  }
}
