# Privacy

Anger Translator has no server and collects nothing. Its authors never see your messages, your API key, or any usage data.

## What leaves your computer

Each time you press Send in Slack, the tool sends the following to the AI provider **you** configured, using **your** API key:

- the text of the draft you are about to send;
- up to 8 of the most recent messages visible in that conversation or thread (each cut to 500 characters), with the sender's display name. These include messages written by other people.

That request goes directly from your computer to the provider (by default Google's Gemini API at `generativelanguage.googleapis.com`). What the provider does with it is governed by their terms, not this project's. If you point the tool at a model running on your own machine, nothing leaves your computer.

Nothing is sent when checking is paused, and nothing is sent anywhere else.

## What is stored on your computer

- **Chrome extension:** your settings and API key, in the extension's local storage in your browser profile.
- **Desktop agent:** your API key in the macOS Keychain; settings and a log in `~/Library/Application Support/AngerTranslator`. The log records the time, length and outcome of each check. It never contains message text.

## Permissions (Chrome extension)

- `app.slack.com`: to see your draft and the conversation, and to hold and replay the Send action.
- `storage`: to keep your settings.
- `generativelanguage.googleapis.com`: to call Gemini. If you choose another provider, Chrome asks you to approve that provider's address.
