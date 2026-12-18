# Anger Translator for Slack

You type the message you want to send. Anger Translator makes it the message you should send.

Every time you press Enter in Slack, the draft is checked first. Calm messages go straight out. Heated, blunt, or curt ones are swapped in the message box for a short, kind, constructive rewrite. You read it, then press Enter again to send it, or click **Undo** to get your original back and send that instead. You always have the last word.

| You type | It becomes |
|---|---|
| are you kidding me? i asked for this THREE days ago. do your job | Have you been able to send that file? I asked three days ago and I'm stuck without it. |
| this is a joke. who signed off on this garbage? fix it now | This one isn't quite there yet. Could you please fix it now? Happy to hop on a call if that's easier! |
| that's wrong | Hmm, I think this might be off. Can we take another look? |
| sounds good, thanks | *(sent as written)* |

![A rewritten draft in the message box, with a pill above it reading "Anger translated. Press Enter to send." and an Undo link](docs/pill.png)

It reads the last few messages of the conversation too, so a rewrite fits as a reply to what was actually said. @mentions survive a rewrite.

> **Unofficial.** This project is not affiliated with, endorsed by, or supported by Slack or Salesforce. It hooks Slack's web client in ways Slack does not document and can break with any Slack update. Read [Risks](#risks-read-this-first) before installing.

## Two ways to run it

| | Chrome extension | macOS desktop agent |
|---|---|---|
| Works with | Slack in the browser (`app.slack.com`), in Chrome 111 or newer | The Slack desktop app on macOS |
| Install | Load the `extension` folder | One script |
| Security cost | None beyond a normal extension | Opens a local debugging port into Slack |
| Recommended | **Yes** | Only if you must stay in Slack.app |

Both need an AI provider. The default is Google Gemini, whose API key is free: get one at [aistudio.google.com/apikey](https://aistudio.google.com/apikey).

### Chrome extension

1. Download this repository (green **Code** button, **Download ZIP**) and unzip it.
2. Open `chrome://extensions`, switch on **Developer mode**, click **Load unpacked**, and pick the `extension` folder.
3. The settings page opens. Paste your API key, click **Save**, then **Test**.
4. Open or reload [app.slack.com](https://app.slack.com) and send a message.

Tip: Chrome can install a page as an app, which gives browser Slack its own window and Dock icon. Other Chromium browsers (Edge, Brave, Arc) should work the same way but have not been tested.

### macOS desktop agent

Requires macOS, Slack.app from [slack.com/downloads](https://slack.com/downloads), and [Node.js](https://nodejs.org) 22 or newer.

```sh
git clone https://github.com/willb2746/angertranslator.git
cd angertranslator
./desktop/install.sh
```

The installer explains the risks, asks for your API key (stored in the macOS Keychain), and starts a background agent that runs at login. Slack then restarts on a **second profile**, so you sign in to your workspaces once more. From then on, whenever you open Slack normally, the agent restarts it with the hook within a few seconds.

Remove it with `./desktop/uninstall.sh` (add `--purge` to also delete settings and the second Slack profile), then quit and reopen Slack.

## Risks: read this first

- **Your messages go to an AI provider.** Each time you press Send, the draft and up to 8 recent messages from that conversation, including other people's, are sent to the provider you configured. Nothing is sent anywhere else, and message text is never written to a log. Many employers forbid sending workplace messages to third parties: check first, or use a local model (below). See [PRIVACY.md](PRIVACY.md).
- **The desktop agent opens a debugging port.** Slack.app refuses a debugging port on its normal profile, precisely so that other software cannot drive it. The agent therefore runs Slack on a second profile with a DevTools port on `127.0.0.1:47823`. While Slack is running, **any program on your Mac can read and control that Slack session** through the port. The Chrome extension has no such exposure.
- **It can break without warning.** It relies on the internal structure of Slack's composer. When Slack changes it, checking may silently stop. If the agent or the AI provider is unreachable, messages send as written rather than getting stuck.
- **Slack's rules.** Slack's [developer policy](https://docs.slack.dev/developer-policy) prohibits unpublished APIs and anything that degrades security. This tool is a local modification of the client, not a Slack app, and whether those terms cover it is not settled. Your workspace's own policies may also forbid it.
- **It adds things.** The model sometimes softens too far or adds an offer you did not make ("happy to help!"). That is why a rewrite is never sent without a second Enter. Read it.

## What is and isn't checked

Checked: Enter, Cmd/Ctrl+Enter, the Send button and the Schedule button, in channels, DMs and threads, in Slack's main window.

Not checked: messages sent from your phone or another device; the Save button when editing a message; sends from the Drafts page; and, with the desktop agent, anything typed in a separate Slack window (a huddle's chat, a popped-out channel).

Each check adds under a second with the default model.

## Customising

**Chrome extension:** click the toolbar icon. You can change provider and model, how often rewrites get an emoji, pause checking, and add your own style notes ("keep everything lowercase", "British spelling").

**Desktop agent:** create `~/Library/Application Support/AngerTranslator/config.json` with any of these, then run `./desktop/install.sh --yes` to reload:

```json
{
  "model": "gemini-flash-lite-latest",
  "emojiChance": 0.2,
  "extraInstructions": "Keep everything lowercase.",
  "timeoutMs": 5000
}
```

To change what counts as rude or how rewrites sound, copy `extension/core/prompt.txt` to `~/Library/Application Support/AngerTranslator/prompt.txt` and edit it; it is plain English. Extension users edit `extension/core/prompt.txt` in place and reload the extension.

### Other AI providers, including local models

Any OpenAI-compatible API works: OpenAI, OpenRouter, or a model on your own machine through [Ollama](https://ollama.com) or LM Studio, in which case no message leaves your computer.

In the extension, choose **OpenAI-compatible** and fill in the base URL and model. For the desktop agent:

```json
{ "provider": "openai", "baseUrl": "http://localhost:11434/v1", "model": "llama3.2", "timeoutMs": 15000 }
```

The API key, if the provider needs one, is the one the installer stored; replace it with
`security add-generic-password -U -a "$USER" -s angertranslator -w "<key>"`.

Pick a small, fast model. The check sits between you and every message.

## How it works

```
extension/
  core/hook.js      runs inside Slack's page: holds Enter/Send, shows the pill, swaps in the rewrite
  core/check.js     one model call: draft + conversation in, { flag, rewrite } out
  core/prompt.txt   the instructions the model follows
  page-bridge.js, content.js, background.js, options.*   Chrome plumbing around core/
desktop/
  agent.mjs         keeps Slack.app on its second profile, injects core/hook.js over the DevTools protocol
  install.sh, uninstall.sh
test/
```

Both hosts share `extension/core`, so the behaviour in Slack is identical.

The hook cancels the Enter key or Send click, asks its host for a verdict, and then either replays the exact same event (calm) or replaces the draft (heated). It only ever attaches to Slack's main window.

## Development

```sh
npm test                               # offline tests, plus live prompt tests if an API key is available
ANGER_TRANSLATOR_API_KEY=... npm test  # supply a key explicitly
npm run check -- "send me the file"    # run one draft through the model
npm run package                        # build angertranslator-extension.zip
```

`test/prompt.test.mjs` runs real drafts through the model. Run it after any change to `prompt.txt`; small models copy the prompt's examples closely, so a change in one place often shows up somewhere else.

What has been tested: the desktop agent against Slack 4.53 on macOS; the extension in Chrome 156 on macOS against a page that reproduces Slack's composer markup, sharing the same `core/hook.js` the desktop agent runs in real Slack. Not yet tested: the extension on Windows or Linux, and a real local model (the OpenAI-compatible path was run against Gemini's OpenAI endpoint and a stub).

## License

[MIT](LICENSE)
