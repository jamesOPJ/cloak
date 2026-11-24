# How to use Cloak

Cloak lets you use cloud AI (Google Gemini) on text you are not allowed to share. Gemini Nano, which runs inside
Chrome on your own computer, finds the private parts and Cloak replaces them with placeholders such as
`[PERSON_1]`. Only the placeholder version goes to the cloud. The answer comes back with placeholders, and Cloak
puts the real values back on your computer.

You work in four steps, top to bottom on one page:

1. **Your text**: paste it, or open a PDF or a picture.
2. **Compare**: see exactly what the cloud will receive, and hide more if needed.
3. **Ask**: write what the cloud AI should do, and send.
4. **Conversation**: read the answer with the real values, and keep chatting.

---

## Before you start

- **Chrome on a computer**: desktop Chrome 139 or newer (Windows 10/11, macOS 13+, Linux or a Chromebook Plus),
  at least 22 GB of free disk space, and a GPU with more than 4 GB of memory or 16 GB of RAM.
- **Gemini Nano**: the first time, Cloak asks before Chrome downloads it (about 10 minutes, one time). Until it is
  ready, Cloak stays locked and sends none of your text anywhere.
- The status at the top right says **On-device AI ready** when you can start.
- **How to use Cloak** (top right) opens this guide.

---

## Step 1: Put your text in

- **Paste** an email, a note, a ticket or a log into the box.
- **Open a PDF or picture** with the button, **drop** a file on the page, or **paste a screenshot**.
  PDFs with text are read inside the extension (pdf.js); pictures and scanned pages are read by Gemini Nano on
  your computer. The file itself is never sent. Text read from a picture can contain misread words: compare it with
  the file.
- **From any web page**: select text (for example in your webmail), right-click, and choose
  **Hide private data with Cloak**. Cloak opens with that text in step 1, line breaks kept.
  If Cloak already has text, nothing is replaced until you choose:

  ![Text from another page waits for your choice](guide/right-click.jpg)

  **Replace your text** starts over with the new text (the current conversation goes away), **Add below** adds it
  under your text, **Ignore** drops it.

Once there is text, step 1 folds into one line. Use **Edit as one block** to edit the whole text, or
**Clear and paste new text** to start over.

---

## Step 2: Check what the cloud will see

![Your text on the left, what the cloud will see on the right, and the Hidden items panel](guide/compare.jpg)

Each sentence of your text (left) sits next to exactly what the cloud will receive (right).

**What the marks mean**

| You see | Meaning |
|---|---|
| Dark label such as `[PERSON_2]` | Hidden. The cloud gets only the label. Click it to see the real value or to send it as it is. |
| Underlined word on the left | A value that is hidden on the right. |
| **Yellow, dashed** | Looks like a name and is still visible. Hide it or keep it. |
| **Purple, dashed** | A sensitive topic (health, legal, an unannounced deal, a personal belief), still visible. Cloak never hides topics on its own: you decide. |
| **Yellow, dotted** | A detail that could still identify someone, found by the indirect-clue check (see below). |
| **Red** | Not English: Cloak could not check it. Hide it yourself or confirm before sending. |

**Edit your text in place**: click any sentence on the left, change it, press Enter (Esc cancels,
Shift+Enter adds a line). Everything is checked again.

**Hide anything else**: select any words, in either column, and press **Hide** (as a new label) or **Hide…** for
more choices:

![The hide menu](guide/hide-menu.jpg)

- **Same as something already hidden**: "Kev" is the same person as "Kevin Liu", so it gets his label and the
  answer says "Kevin Liu".
- **A new label**: pick the kind (person, company, amount…).
- **Or type your own word**: the cloud sees your word instead (for example "Client B"); tick *Remember your word*
  to add it to Your rules.

### The Hidden items panel (right)

Everything hidden, grouped by kind (People, Companies, Emails…), with **Search** and a sort menu.
Click an item to jump to it in the text.

- **To check** lists what needs your decision: possible names, sensitive topics, indirect clues and non-English
  parts. Press **Hide** or **Keep** on each, or **Hide all** / **Keep all**. Decided items stay in the list with
  **Undo**.
- **Move** lets you drag the panel anywhere; **–** folds it.

### What Cloak checked, and hiding more yourself

![What Cloak checked, and Hide more yourself](guide/checks.jpg)

**What Cloak checked** lists what ran on your computer before anything is sent:

- **Rules**: emails, phone numbers, amounts, account and card numbers, IDs, passwords, API keys and other fixed
  formats, found instantly.
- **On-device AI**: people, companies and addresses found by Gemini Nano.
- **Sensitive**: topics still visible, with **Hide them** / **Keep**.
- **Review**: words that still look like names.
- **Indirect clues**: names are gone, but "the only pediatric cardiologist at [ORG_1]" can still tell a reader who
  it is. Press **Check on this computer**: Gemini Nano reads the hidden version and lists such details under
  To check. It runs on your computer on purpose: asking the cloud would send the very clues it looks for.

**Hide more yourself**:

- **Your rules**: always replace a word with your own, for example *Acme Corp, Acme* → *Client A*.
  Choose whether the answer shows the original again. One rule is for one thing written in different ways: every
  word in it comes back as the same word. Pick a replacement the AI would not write by itself (*Client A*, not
  *test*), because the answer is restored by finding that word.
- **Lists**: for many different people or companies, such as a client list. Paste a column of names from Excel or
  Google Sheets, or open a CSV file. Every entry gets its own label (or a stable code name such as
  *Employee-017*), so the answer puts back exactly the right one. Parts of a name ("Yi-Wen") are hidden too; a
  part that is also an everyday word ("Grace" in *Grace Liu*) is hidden when the full name is in the text and the
  word reads as a name: after *Dear*, *Hi*, *Mr.* or a comma, after a lowercase word ("ask Grace"), as a speaker
  ("Grace: …") and on a signature line. It stays at the start of a sentence ("Grace period ends Friday") and in
  headings or capitals. If two people share it (Grace Liu and Grace Chen), it comes back as just "Grace".
  If a rule holds several different names or words, Cloak offers **Make it a list**.

Rules and lists are saved in Chrome on your computer, never sent anywhere.

**Copy cloud version** (top right of step 2) copies exactly what the cloud would receive, if you want to paste it
somewhere else.

---

## Step 3: Ask the cloud

Write what the cloud AI should do, for example *Rewrite this politely and keep every detail*. Your instruction is
checked for names too. The box **What the cloud will see** under it shows exactly what will be sent, and its first
line says how far the check is:

- *Checking your instruction for names on this computer… not final yet*: the preview is faded until the check ends.
- *✓ Checked on this computer · 1 hidden (1 name)*: what was hidden, and anything still visible (yellow: possible
  names, purple: sensitive details, click to hide).
- A red line: the check could not read Gemini Nano's answer (what it answered is shown). Read your instruction yourself.

**Save this instruction** keeps it as a button for next time.

Press **Ask cloud Gemini**. Cloak may stop once to make sure:

![A word that looks like a name is still visible](guide/ask.jpg)

| The button says | What to do |
|---|---|
| **Ask cloud Gemini (2 sensitive details visible)** | Fine to send; it reminds you that topics you kept are visible. |
| **Ask cloud Gemini (1 possible name visible)** | Hide it in To check, or press again: the button turns red and says **Send anyway**, and the second press sends it as it is. |
| **Waiting for the name check…** / **Checking your instruction…** | Gemini Nano is still reading your text or your instruction. Wait a few seconds. |
| **Send as written (instruction not checked)**, in red | The on-device check of your instruction failed (the list under *What Cloak checked* says so). Read the instruction yourself: this press sends it exactly as written, and the AI use record counts it. |
| A box to tick before sending | The on-device check failed, or a part is not English. Read the right column yourself, then tick and send. |

---

## Step 4: Read the answer and keep chatting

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
number is hidden too. The same **What the cloud will see** box shows your reply exactly as it will be sent, and the
**Send** button says when a sensitive detail is still visible.

![A reply, checked on this computer, exactly as the cloud will see it](guide/reply.jpg)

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

- **Never stored**: your text, the conversation and the answers. Closing or reloading the tab clears them. Copy
  what you need, or download the record.
- **Kept in Chrome on your computer**: your rules, your lists, your saved instructions, and where you put the
  panel.
- **Sent to the cloud**: only the right-hand column of step 2 (with your instruction and follow-ups, hidden the same
  way).

---

## When something goes wrong

| Message | What it means | What to do |
|---|---|---|
| *This computer can't run Chrome's built-in AI* | Gemini Nano can't run here. | Use a computer that meets the requirements above, or watch the 2-minute demo linked on that screen. |
| *Downloading Gemini Nano…* | First-time download. | Keep Chrome open; Cloak opens when it finishes. |
| *On-device AI: check failed — confirm below* | Gemini Nano answered in a way Cloak could not read. | Read the right column yourself, tick the box, then send; or edit the text to check again. |
| *Your instruction could not be checked for names on this computer* (or *Your message…*) | Same, for your instruction or a follow-up. | Read it yourself. Fix it and the check runs again, or press the red **Send as written (not checked)** button to send it as it is (the AI use record counts it). |
| *Your text changed while Cloak was checking it* | You edited while Ask was checking. | Wait for the check, then press Ask again. |
| *Google is busy; Cloak is trying again (2 of 3)…* | Google's servers are overloaded for a moment. | Wait: Cloak tries up to three times on its own. |
| *Cloud Gemini is busy right now* | Google's servers are overloaded for a moment. Cloak already tried three times. | Your text and conversation are still there: press again in a minute. |
| *Indirect clues: check failed* | Gemini Nano did not answer the clue check in a usable way. | Press **Try again**, or read the right column yourself. |
| Red parts, *Not English* | Cloak finds names in English only. | Hide those parts by selecting them, or add the words to Your rules. |

---

## Limits

- Finding names needs English text. Fixed-format rules (emails, numbers, IDs, keys) work in any language.
- Cloak hides what it finds. It cannot know your project code names or nicknames unless you add them to Your rules
  or Lists.
- Replacing names with placeholders reduces what the cloud learns; it is not anonymization. That is why Cloak also
  points out sensitive topics and indirect clues, and shows you exactly what will be sent.
- Gemini Nano is a small model and can miss a name. Look at the right column before you send.
