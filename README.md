# Cloak — use cloud AI without handing it your clients' data

Cloak is a Chrome extension for people who are not allowed to paste personal data into cloud AI:
HR staff, lawyers, clinic admins, support agents, engineers with logs full of keys.

It works like any AI chat: one box, and your chats behind ☰ on the left. You write your message (your text and what to
do with it). **Gemini Nano, running inside Chrome on your own computer, finds the private parts**
(names, companies, addresses, sensitive topics) and fixed rules catch the rest (emails, phone numbers, amounts,
card and account numbers, IDs, passwords, API keys, IBANs…). Everything private becomes a placeholder such as
`[PERSON_1]`. **Only the placeholder text goes to cloud Gemini.** The answer comes back with placeholders and is
**restored on your computer**, so you read it with the real names, and you can keep chatting the same way. Under the
box, **What the cloud will see** shows exactly what will be sent, and **Hidden items** on the right lists everything
hidden.

Hiding names is where Cloak starts. Masking and restoring alone is a known idea (Umbra, LLM Guard); what Cloak adds:
**it checks on your computer what could still identify someone once the names are gone** ("the only pediatric
cardiologist at [ORG_1]"), **it checks every answer** (which of your details the cloud left out, a password or account
number put back), and **it keeps an AI use record**, a disclosure to paste and the full exchange exactly as sent, for
the employer, client, court or journal that asks how AI was used.

**Demo video (2:44, recorded on a MacBook with the real Gemini Nano):** https://youtu.be/LtFT3WnTtVI · **How to use it, step by step:** [docs/GUIDE.md](docs/GUIDE.md)
(also inside Cloak: **How to use Cloak**, top right)

![One box like any AI chat: your message, exactly what the cloud will see under it, your chats in a drawer behind ☰ (rename, pin, open in a new tab) and the Hidden items panel on the right](docs/chat.png)

| The answer, restored on your computer | A scanned PDF read by Gemini Nano, then hidden |
|---|---|
| ![A cloud answer with the real names put back on this computer](docs/answer.png) | ![A scanned parking notice read on the device, names and numbers replaced by placeholders](docs/scanned-pdf.png) |

Built for #BuildHybridAI 2026 (Firebase AI Logic). All code in this repository was written during the hackathon
(started November 14, 2026).

## How Cloak uses Firebase AI Logic (hybrid inference)

The split between on-device and cloud is the privacy boundary, not a fallback:

| Step | Where | Firebase AI Logic | What it sees |
|---|---|---|---|
| Read pictures and scanned PDF pages into text | **On device** — Gemini Nano (image input) | `ONLY_ON_DEVICE` | the picture |
| Find names, companies, addresses | **On device** — Gemini Nano in Chrome | `InferenceMode.ONLY_ON_DEVICE` (never falls back to the cloud) | your original text |
| Flag sensitive topics (health, legal, unannounced deals, personal beliefs) | **On device** | `ONLY_ON_DEVICE` | your original text |
| Spot details that could still identify someone ("the only cardiologist at [ORG_1]") | **On device**, when you ask | `ONLY_ON_DEVICE` | the hidden version |
| Answer, rewrite, summarize, keep chatting | **Cloud** — Gemini | `InferenceMode.ONLY_IN_CLOUD` | placeholders only |
| Put the real values back | **On device** (plain code) | — | — |

- **Remote Config** holds the on-device prompts (`names_prompt`, `topics_prompt`, `clues_prompt`, `ocr_prompt`), the cloud system instruction
  (`cloud_system`) and the cloud model (`cloud_model`), so they can be tuned without shipping a new build. The published
  template is [`remoteconfig.template.json`](remoteconfig.template.json); a remote value that would switch a protection
  off (an on-device prompt without `{text}`) is ignored and the built-in value is used.
- **App Check** is wired in with the debug provider, as the rules allow; the debug token ships only in the judges'
  build (the release zip) and will be revoked after judging.
- If this computer cannot run Gemini Nano, Cloak stays locked and sends none of your text: there is no
  "half-protected" mode. Gemini Nano is only downloaded after the user agrees (size, time and disk space are shown first).
- **Why not `PREFER_ON_DEVICE`:** its automatic cloud fallback would send the original text to cloud Gemini whenever
  the device model is missing or busy, which is exactly the leak Cloak exists to prevent. Finding runs with
  `ONLY_ON_DEVICE`, answering with `ONLY_IN_CLOUD`, and nothing in between.

**Measured on a real device** (MacBook, Chrome 154, November 14): with the plain-list prompt Cloak uses, Cloak hid
27 of 27 private values in four sample texts, two runs each (people, companies and addresses found by Gemini Nano,
the rest by fixed rules), with no invented names and about 2 seconds per text. It is a small test, not a benchmark,
and Gemini Nano's answers can differ between runs, so Cloak adds safety nets: fixed-format rules, repair of near-miss
names, and a "looks like a name" check that must be hidden or confirmed before anything is sent. The demo video was
recorded on that MacBook with the real Gemini Nano.

Code: [`src/ai.js`](src/ai.js) (Firebase AI Logic), [`src/redact.js`](src/redact.js) (rules, masking, restoring),
[`src/fileread.js`](src/fileread.js) (PDFs and pictures), [`src/panel.js`](src/panel.js) (the app).

## Features

- **Open a PDF or a picture** (button, drag and drop, or paste a screenshot): PDFs with text are read by
  [pdf.js](https://mozilla.github.io/pdf.js/), shipped inside the extension, with no network at all; pictures and
  scanned pages are read by Gemini Nano on this computer. The file itself is never sent: its text goes through the
  same hiding as pasted text, and text read from pictures is marked for checking against the file.
- **Indirect clues, checked on this computer**: names are gone, but "the only pediatric cardiologist at [ORG_1]" or
  "her car accident on Route 9 last Friday" can still tell a reader who it is. Press **Check on this computer**:
  Gemini Nano reads the hidden version and lists such details under To check, marked in the preview; you decide what
  to hide. This runs on the device on purpose: asking the cloud would send the very clues it looks for.
- **Right-click in any page**: select text in your webmail or any page, right-click, **Hide private data with Cloak**:
  Cloak opens with that text in the box (line breaks kept). If Cloak already has text, it asks first: replace, add
  below, or ignore. The text is handed over in Chrome's memory only (`chrome.storage.session`) and deleted once taken.
- **What the cloud will see**, under the box, for your first message and every reply, with a status line: still
  checking (faded, not final yet), checked on this computer (what was hidden, what is still visible), or could not
  be checked (with what Gemini Nano answered). **Compare sentence by sentence** shows your text and the cloud's
  version side by side in the same box; click a sentence to edit it in place.
- **Chats**, a drawer that slides out from the left (☰): every chat is saved after each answer, only in Chrome on this
  computer (the extension's own IndexedDB, never sent), so you can open it again with the answers restored, the same
  placeholders and its AI use record. Rename (✎) or pin (📌) a chat, open one in a new tab (↗) to keep several side
  by side. One press on × asks, the second deletes; saving can be turned off.
- **Hidden items panel**, always on the right: Your rules and Lists at the top; everything hidden, grouped by kind,
  with search and sort; a "To check" list of possible
  names, sensitive topics and non-English parts with Hide / Keep / Undo; click an item to jump to it. The panel can
  be moved anywhere with its Move button.
- **Select any text to hide it**: as a new placeholder, as the same thing as an already hidden value, or as your own
  word.
- **Your rules** (always replace "Acme Corp, Acme" with "Client A") and **Lists** (paste a column of people,
  companies or projects from Excel or Google Sheets, or open a CSV file; every entry gets its own placeholder; optional stable code names such as
  `Employee-017`).
- **Rule pack**: API keys of many vendors, JWTs, private keys, connection strings, internal hosts and IPs,
  usernames in paths, IBAN/SWIFT/routing numbers, tax IDs and national IDs of many countries, and phone numbers
  and amounts written the way each country writes them (030 12345678, 0912-345-678, 1.250,00 €, CHF 1'250.00, ₹5,00,000).
- **Conversation**: your first message shows exactly what was sent; answers are restored on your computer, with
  "Show changes" and "As sent"; follow-ups are masked too, the cloud gets the whole conversation (placeholders only),
  and a value keeps the same placeholder for the whole conversation.
- **AI use record**: more and more employers, clients, courts and journals ask how AI was used. Under the
  conversation, **Copy disclosure** gives a ready-to-paste statement ("drafted with the help of Google Gemini …
  Cloak replaced 4 private details on this computer … the real values of the replaced details never left this
  computer") and
  **Download full record** saves an HTML file with the models, the checks that ran, and the whole exchange exactly as
  sent and received. Every value Cloak replaced appears only as its placeholder, and both say how many details you
  chose to leave visible, so both can be shared. It documents the process; it is not a cryptographic proof.
- **Honest warnings**: if an answer leaves out details from your text, Cloak says which kinds and offers
  "Ask again, keep everything"; text Cloak cannot check (non-English) must be confirmed before sending; words that
  still look like names must be hidden or sent with a second press; an answer that puts back one of your passwords,
  keys or account numbers says so.
- **Permissions**: `activeTab` + `scripting` only to read the text you right-clicked, `contextMenus` for that menu
  item, `storage` for your rules and lists, `clipboardWrite` for Copy. No host permissions: Cloak cannot read any page
  on its own.
- Your text never leaves this computer. Chats (with your text and the real values, so answers can be shown again)
  are kept only in this extension's IndexedDB; rules and lists in `chrome.storage.local`. Both stay on this computer.

## Try it (judges)

No computer that can run Gemini Nano? Cloak locks itself on purpose when the on-device model cannot run (it never
falls back to the cloud), so the [demo video](https://youtu.be/LtFT3WnTtVI) shows the whole flow, recorded on a
MacBook with the real Gemini Nano. Tip: `chrome://on-device-internals` shows whether the Gemini Nano model is already
on your computer; if it is, Cloak works at once.

Requirements: desktop Chrome 139 or newer (Windows 10/11, macOS 13+, Linux), at least 22 GB free disk space, and
a GPU with more than 4 GB of memory or 16 GB of RAM (Chrome's requirements for Gemini Nano).

1. Download `cloak.zip` from the latest [release](../../releases) and unzip it.
2. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, choose the unzipped `cloak` folder.
3. Cloak opens in a tab. If Gemini Nano is not on this computer yet, press **Download Gemini Nano** (one time,
   about 10 minutes).
4. In the box, write what to do and paste a text with personal data, for example "Rewrite this politely and keep
   every detail:" and the sample below. Look at **What the cloud will see** under it, then press **Send**. Reply in
   the same box.
5. Optional: drop a PDF or a screenshot onto the page instead. Fictional test files are in
   [`test/fixtures`](test/fixtures): a letter PDF, an email screenshot and a scanned notice.

Sample text (all made up):

```
Hi Margaret, following up on the Hollister & Vance settlement. Our client, Daniel Okafor, can accept $185,000
if payment reaches account 4471-2290-118 by March 3. Call me at (415) 555-0142 or reply to
d.reyes@hollistervance.example. Best, Diana Reyes
```

## Build from source

Needs Node.js 22.

```
npm install
```

Create `.env` with your own Firebase web app config and an App Check debug token (Firebase console → App Check →
Manage debug tokens). Names only, values are yours:

```
FIREBASE_API_KEY=
FIREBASE_AUTH_DOMAIN=
FIREBASE_PROJECT_ID=
FIREBASE_STORAGE_BUCKET=
FIREBASE_MESSAGING_SENDER_ID=
FIREBASE_APP_ID=
APPCHECK_DEBUG_TOKEN=
```

Enable Firebase AI Logic (Gemini Developer API) in that project, then:

```
node build.mjs          # unpacked extension in dist/
node build.mjs --zip    # also cloak.zip
```

## Tests

```
npm test                # 160 unit tests: rules (incl. phone/amount/ID formats of 20+ countries), masking, restoring, lists, topics, diffs, PDF text layout, speed on hostile input
node e2e/privacy.e2e.mjs [--dark] [--narrow] [--download] [--no-fake]
node e2e/files.e2e.mjs  # PDFs, screenshots, scanned pages (fictional files in test/fixtures)
```

The end-to-end tests drive the real extension in Chrome, record **every network request body**, and fail if any of
~100 sensitive values from the test texts appears in any of them. They use a scripted stand-in for Gemini Nano, so
they test Cloak's pipeline, not Nano's accuracy (see the real-device numbers above). Every protection was also
checked the other way round: break it on purpose, and a test must fail. `npm install` also installs Puppeteer (with
its own Chrome) for these tests; they load the build in `dist/`, so run `node build.mjs` first.

## Limits

- Replacing names with placeholders reduces what the cloud learns; it is not anonymization. That is why Cloak also
  flags sensitive topics and indirect clues, and shows you exactly what will be sent before anything is.
- Finding names needs English text (Gemini Nano's supported languages); fixed rules work on any text. Non-English
  parts are marked in red and must be hidden by hand or confirmed before sending.
- Cloak hides what it finds; it cannot know your private project names or nicknames unless you add them to
  Your rules or Lists.
- Text read from pictures can contain misread or skipped words (Gemini Nano is a small model). Cloak never sends
  the picture, so a misread word can only make the text less accurate, not leak the picture. PDFs: up to 300 pages,
  and up to 20 scanned pages per file; password-protected PDFs must be copied and pasted.

## License

Apache License 2.0 — see [LICENSE](LICENSE).
