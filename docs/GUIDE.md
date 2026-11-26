# How to use Cloak

Cloak lets you use cloud AI (Google Gemini) on text you are not allowed to share. Gemini Nano, which runs inside
Chrome on your own computer, finds the private parts and Cloak replaces them with placeholders such as
`[PERSON_1]`. Only the placeholder version goes to the cloud. The answer comes back with placeholders, and Cloak
puts the real values back on your computer.

It works like any AI chat, with one difference: before anything is sent, you see exactly what the cloud will get.

1. **Write your message** in the box: your text and what to do with it, for example *Rewrite this politely:*
   followed by your email. You can also open a PDF or a picture, or right-click text in any page.
2. **Look at “What the cloud will see”** under the box: your message with names and numbers replaced by labels.
   **Hidden items** on the right lists everything that was hidden.
3. **Send.** The answer comes back with the real values put back on your computer.
4. **Keep chatting** in the same box. **New chat** (top left) starts over, and **Chats** (☰) keeps your chats on this
   computer so you can open one again.

---

## Before you start

- **Chrome on a computer**: desktop Chrome 139 or newer (Windows 10/11, macOS 13+, Linux or a Chromebook Plus),
  at least 22 GB of free disk space, and a GPU with more than 4 GB of memory or 16 GB of RAM.
- **Gemini Nano**: the first time, Cloak asks before Chrome downloads it (about 10 minutes, one time). Until it is
  ready, Cloak stays locked and sends none of your text anywhere.
- The status at the top right says **On-device AI ready** when you can start.
- **How to use Cloak** (top right) opens this guide.

---

## 1. Write your message

- **Type or paste** in the box: an email, a note, a ticket or a log, and what the AI should do with it. The whole
  message is checked, your instruction included. **Ctrl+Enter** (⌘+Enter on a Mac) sends.
- **Open a PDF or picture** with the button under the box, **drop** a file on the page, or **paste a screenshot**.
  PDFs with text are read inside the extension (pdf.js); pictures and scanned pages are read by Gemini Nano on
  your computer. The file itself is never sent. Text read from a picture can contain misread words: compare it with
  the file. During a chat, a file's text goes into the reply box, so the conversation goes on.
- **From any web page**: select text (for example in your webmail), right-click, and choose
  **Hide private data with Cloak**. Cloak opens with that text in the box, line breaks kept.
  If Cloak already has text, nothing is replaced until you choose:

  ![Text from another page waits for your choice](guide/right-click.jpg)

  **Replace your text** starts over with the new text, **Add below** adds it under your text, **Ignore** drops it.
  During a chat the choices are **Add to your reply** (into the reply box) and **New chat with it**; the chat you
  were in stays in **Chats**.

---

## 2. Look at “What the cloud will see”

![Your message, and under it exactly what the cloud will see](guide/message.jpg)

The box under your message shows exactly what will be sent. Its first line says how far the check is:

- *Checking for names on this computer… not final yet*: the preview is faded until Gemini Nano has finished.
- *✓ Checked on this computer · 10 hidden (5 names, 1 amount, …)*: what was hidden, then anything still visible.
- A red line: Gemini Nano answered in a way Cloak could not read (what it answered is shown). Read the preview
  yourself and tick the box that appears before sending.

**What the marks mean**

| You see | Meaning |
|---|---|
| Dark label such as `[PERSON_2]` | Hidden. The cloud gets only the label. Click it to see the real value or to send it as it is. |
| **Yellow, dashed** | Looks like a name and is still visible. Hide it or keep it. |
| **Purple, dashed** | A sensitive topic (health, legal, an unannounced deal, a personal belief), still visible. Cloak never hides topics on its own: you decide. Click it to hide it. |
| **Yellow, dotted** | A detail that could still identify someone, found by the indirect-clue check (see below). |
| **Red** | Not English: Cloak could not check it. Hide it yourself or confirm before sending. |

Under the preview:

- **Check for indirect clues**: names are gone, but "the only pediatric cardiologist at [ORG_1]" can still tell a
  reader who it is. Gemini Nano reads the hidden version and lists such details under To check. It runs on your
  computer on purpose: asking the cloud would send the very clues it looks for.
- **Compare sentence by sentence**: inside the same box, in place of the preview: your text on the left, what the
  cloud will see on the right, one sentence per row. Click a sentence on the left to edit it in place (Enter saves,
  Esc cancels, Shift+Enter adds a line). **Back to the preview** returns.

  ![Your text on the left, what the cloud will see on the right](guide/compare.jpg)

- **Copy cloud version** copies exactly what the cloud would receive.
- **What Cloak checked on this computer** opens the full list: rules (emails, phone numbers, amounts, account and
  card numbers, IDs, passwords, API keys…), names found by Gemini Nano, sensitive topics, words that still look like
  names, and the indirect-clue check.

### Hide more, and the Hidden items panel

**Hide anything else**: select any words in “What the cloud will see” (or in the comparison) and press **Hide** (as
a new label) or **Hide…** for more choices:

![The hide menu](guide/hide-menu.jpg)

- **Same as something already hidden**: "Kev" is the same person as "Kevin Liu", so it gets his label and the
  answer says "Kevin Liu".
- **A new label**: pick the kind (person, company, amount…).
- **Or type your own word**: the cloud sees your word instead (for example "Client B"); tick *Remember your word*
  to add it to Your rules.

**Hidden items** (on the right, all the time) lists everything hidden, grouped by kind, with **Search** and a sort
menu. Click an item to jump to it.

- **To check** lists what needs your decision: possible names, sensitive topics, indirect clues and non-English
  parts. Press **Hide** or **Keep** on each, or **Hide all** / **Keep all**. Decided items stay in the list with
  **Undo**.
- **Move** lets you drag the panel anywhere; **–** folds it.
- At the top, **Hide more yourself** (there even before you type, so you can set them up first):
  - **Your rules**: always replace a word with your own, for example *Acme Corp, Acme* → *Client A*. One rule is
    for one thing written in different ways: every word in it comes back as the same word. Pick a replacement the
    AI would not write by itself (*Client A*, not *test*), because the answer is restored by finding that word.
  - **Lists**: for many different people or companies, such as a client list. Paste a column of names from Excel
    or Google Sheets, or open a CSV file. Every entry gets its own label (or a stable code name such as
    *Employee-017*), so the answer puts back exactly the right one. Parts of a name ("Yi-Wen") are hidden too; a
    part that is also an everyday word ("Grace" in *Grace Liu*) is hidden after *Dear*, *Hi* or a comma and on a
    signature line, but not at the start of a sentence ("Grace period ends Friday" stays).
    If a rule holds several different names or words, Cloak offers **Make it a list**.

Rules and lists are saved in Chrome on your computer, never sent anywhere.

---

## 3. Send

Press **Send**. Cloak may stop once to make sure:

![A word that looks like a name is still visible](guide/ask.jpg)

| The button says | What to do |
|---|---|
| **Send (2 sensitive details visible)** | Fine to send; it reminds you that topics you kept are visible. |
| **Send (1 possible name visible)** | Hide it in To check, or press again: the button turns red and says **Send anyway**, and the second press sends it as it is. |
| **Waiting for the name check…** | Gemini Nano is still reading. Wait a few seconds. |
| A box to tick before sending | The on-device check failed, or a part is not English. Read the preview yourself, then tick and send. |

---

## 4. Read the answer and keep chatting

![The answer, its buttons, and Show how you used AI](guide/answer.jpg)

Your message appears as it was sent (placeholders). The answer appears with the real values put back on your
computer.

- **Copy** copies the answer with the real values.
- **Show changes** marks what changed compared with your text (or the previous answer).
- **As sent** shows exactly what the cloud returned, with placeholders. It stays on until you press it again.
- A yellow box warns when the answer contains one of your passwords, keys, account numbers or IDs: check it before
  you send the answer to anyone.
- **This answer doesn't include N items from your text** tells you which kinds the cloud left out (open
  *Show which ones* to see them; only you can). **Ask again, keep everything** asks for them.

**Keep chatting** in the box under the answer: Enter sends, Shift+Enter adds a line. Every message is hidden first,
and a value keeps the same label for the whole conversation: below, Tom Lin is still `[PERSON_3]`, and the new phone
number is hidden too. The same **What the cloud will see** box shows your reply exactly as it will be sent, a new
name shows up in Hidden items while you write, and the **Send** button says when a sensitive detail is still visible.

![A reply, checked on this computer, exactly as the cloud will see it](guide/reply.jpg)

| The reply's button says | What to do |
|---|---|
| **Checking your message…** | Gemini Nano is checking your reply for names. Wait a moment. |
| **Send as written (not checked)**, in red | The check could not read Gemini Nano's answer (the red line above says what it answered). Read your reply: this press sends it exactly as written, and the AI use record counts it. |

**New chat** (next to the reply box) starts over with an empty box.

---

## Your chats

**☰** (top left) opens **Chats** from the left, like in any AI chat; **✕**, **Esc** or a click outside closes it.
Each chat has four buttons under its title: **✎** rename, **📌** pin, **↗** open in a new tab, **×** delete.

- A chat is saved after its first answer, and again after every answer, **only in Chrome on this computer**. It is
  never sent anywhere. Its title is the first line of what was sent, so it shows placeholders, not names.
- **Click a chat** to open it again: the answers with the real values, the same labels for the same people (a reply
  that names Sarah Lin again still sends `[PERSON_2]`), the reply box, and **Show how you used AI**.
- **✎ Rename**: type a name and press Enter (Esc cancels; an empty name goes back to the first line as sent). The name
  is kept only on this computer, like the chat. **📌 Pin** keeps a chat at the top of the list, under *Pinned*.
- **Several chats at once**: **↗** next to a chat opens it in a new tab, and **↗ New tab** starts a new chat in
  another tab, so you can keep several chats open side by side (⌘/Ctrl+click on a chat or on **+ New chat** does the
  same). Each tab is its own conversation; the list, deleting and the save switch are shared by all Cloak tabs.
- **×** asks first (*Delete?*); a second press deletes the chat from this computer. **Delete all chats** works the
  same way. A deleted chat is not saved again, even if it is still open in another Cloak tab.
- Untick **Save chats on this computer** to stop saving new answers, in every Cloak tab (chats already saved stay
  until you delete them).
- While Cloud Gemini is answering, wait for the answer before you start a new chat or open another one.

---

## Show how you used AI

Employers, clients, courts and journals increasingly ask how AI was used.

- **Copy disclosure** copies a short statement to paste into your document or email, for example:
  *AI use: drafted with the help of Google Gemini (…) through Cloak on … Before anything was sent, Cloak replaced
  4 private details on this computer with placeholders (2 names, 1 amount, 1 account or card detail) … the real
  values of the replaced details never left this computer.*
- **Download full record** saves an HTML file: the models, the checks that ran, and the whole exchange exactly as
  sent and received.

Values Cloak replaced appear only as placeholders. If you chose to send something as it was (a possible name you
kept, a topic you kept, a message the on-device check could not read), both say how many. The record documents
how you worked; it is not a cryptographic proof.

---

## What Cloak keeps, and what it never keeps

- **Sent to the cloud**: only what “What the cloud will see” shows, for your first message and for every reply.
  Never your text as written, and never the real values behind the labels.
- **Kept only in Chrome on this computer**: your chats (your text, the conversation and the real values, so an
  answer can be shown again), your rules, your lists, and where you put the panels. Delete chats in **Chats**, or
  untick **Save chats on this computer** there.

---

## When something goes wrong

| Message | What it means | What to do |
|---|---|---|
| *This computer can't run Chrome's built-in AI* | Gemini Nano can't run here. | Use a computer that meets the requirements above, or watch the 3-minute demo linked on that screen. |
| *Downloading Gemini Nano…* | First-time download. | Keep Chrome open; Cloak opens when it finishes. |
| *⚠ Could not be checked for names* (red, above the preview) | Gemini Nano answered in a way Cloak could not read; what it answered is shown. | Read the preview yourself, tick the box, then send; or edit the text to check again. |
| *Your message could not be checked for names on this computer* | Same, for a reply. | Read it yourself. Fix it and the check runs again, or press the red **Send as written (not checked)** button to send it as it is (the AI use record counts it). |
| *Your text changed while Cloak was checking it* | You edited while Send was checking. | Wait for the check, then press Send again. |
| *Cloud Gemini is answering… 34 s · Google is slower than usual* | Google is taking longer than usual (now and then a request hangs). | Wait: after 75 s Cloak sends it again on its own. |
| *Google did not answer; Cloak is trying again (2 of 3)…* | Google's servers were busy or did not answer in time. | Wait: Cloak tries up to three times on its own. |
| *Cloud Gemini is busy right now* | Google's servers are overloaded for a moment. Cloak already tried three times. | Your text and conversation are still there: press again in a minute. |
| *indirect clues: check failed* | Gemini Nano did not answer the clue check in a usable way (what it answered is shown). | Press **Check for indirect clues** again, or read the preview yourself. |
| Red parts, *Not English* | Cloak finds names in English only. | Hide those parts by selecting them, or add the words to Your rules. |

---

## Limits

- Finding names needs English text. Fixed-format rules (emails, numbers, IDs, keys) work in any language.
- Cloak hides what it finds. It cannot know your project code names or nicknames unless you add them to Your rules
  or Lists.
- Replacing names with placeholders reduces what the cloud learns; it is not anonymization. That is why Cloak also
  points out sensitive topics and indirect clues, and shows you exactly what will be sent.
- Gemini Nano is a small model and can miss a name. Look at “What the cloud will see” before you send.
