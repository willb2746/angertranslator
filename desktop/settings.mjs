// Where the desktop agent keeps its state, and the settings it runs with.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DEFAULTS } from '../extension/core/check.js';

/** config.json, prompt.txt (both optional), agent.log and the hooked Slack profile live here. */
export const HOME_DIR = join(homedir(), 'Library/Application Support/AngerTranslator');

const shipped = name => readFileSync(new URL(`../extension/core/${name}`, import.meta.url), 'utf8');
function userFile(name) {
  const path = join(HOME_DIR, name);
  return existsSync(path) ? readFileSync(path, 'utf8') : null;
}

function keychainKey() {
  try {
    const args = ['find-generic-password', '-s', 'angertranslator', '-w'];
    return execFileSync('security', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
}

export const settings = {
  ...DEFAULTS,
  // Local DevTools port the hooked Slack listens on.
  port: 47823,
  ...JSON.parse(userFile('config.json') ?? '{}'),
  apiKey: process.env.ANGER_TRANSLATOR_API_KEY ?? keychainKey(),
};
export const prompt = userFile('prompt.txt') ?? shipped('prompt.txt');
export const hook = shipped('hook.js');
