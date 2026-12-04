# Email Vault

Email Vault is a private, local-first Chrome extension for building a searchable lifecycle-email swipe file from Gmail.

Current package version: 0.2.1

## Install

1. Unzip the package.
2. In Chrome, open `chrome://extensions`.
3. Turn on **Developer mode**.
4. Select **Load unpacked** and choose the `email-vault` folder.
5. Reload any Gmail tabs that were already open.

## Use

1. Open an individual email in Gmail.
2. Click the Email Vault extension and choose **Capture email**.
3. Choose **Open visual library** to search, filter, review, retag, or annotate saved emails.

## How categorization works

The extension inspects the subject, rendered copy, sender domain, and campaign parameters found in email links. It uses those clues to infer the company and lifecycle type. The inferred fields are always editable.

## Privacy and storage

Version 0.1 stores captures in the extension's browser-local IndexedDB. Nothing is sent to a server. Removing the extension can remove its stored library, so treat this as a private MVP rather than a durable team archive.

## Current limitations

- Built for Gmail's current desktop interface; Gmail selector changes may require an update.
- Some externally hosted images may be replaced with a blank placeholder if their server blocks safe embedding. This prevents cross-origin images from breaking the entire capture.
- Very long emails are capped at 16,000 CSS pixels to keep captures usable and storage reasonable.
- Data does not sync between computers yet.
