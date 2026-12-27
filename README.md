<div align="center">

# Inner Selves

**Every character gets a voice in their head — and it wants you.**

[![SillyTavern](https://img.shields.io/badge/SillyTavern-1.19-2f3640?style=flat-square)](https://github.com/SillyTavern/SillyTavern)
[![version](https://img.shields.io/badge/version-1.1.0-2f3640?style=flat-square)](https://github.com/HakaiGod420/st-inner-selves/releases)
[![license](https://img.shields.io/badge/license-MIT-2f3640?style=flat-square)](LICENSE)

<img src="docs/chat.png" alt="Inner Machi lines rendered in purple italics under the character's reply" width="880">

</div>

---

## The problem

Writing the inner-self mechanic into a character card works — once. Then you import a second character and paste the
same wall of rules again. Every card carries its own copy, the format instruction burns a long `<span style="...">`
tag on every line the model remembers to write, and nothing keeps track of the "never instant, needs build-up" part
from one reply to the next. When the prompt drifts, you edit every card you own.

Inner Selves moves the mechanic out of the card and into the extension. The card holds the character; the extension
holds the inner self.

## What it does

- **On for every character by default.** No setup per card — enable the extension and every character has an inner
  self on the next reply. Import a new card, it has one too.
- **Your prompt, editable.** The default is the full "Inner Selves" ruleset (existence, visibility, kind, goal,
  interaction, takeover). *Kind*, *Goal*, *Rules* and *Format* are separate fields you can rewrite in plain words —
  what kind of inner self they are and what they want is never hard-coded.
- **One compact block, injected at depth.** A single system message is placed one message above the last user
  message (configurable depth 0–20), so the rules stay close to the generation point instead of living in every
  card. Blank fields are skipped. `{{char}}` and `{{user}}` stay as macros and are resolved by SillyTavern.
- **Cheap to write, pretty to read.** The model writes `[IS Machi] text` on its own line — about 3 tokens instead
  of a full `<span>` tag. The extension's message-formatter hook rewrites it to the colored, italic
  `Inner Machi:` line at render time, in history, swipes and old messages alike. The chat log keeps the short marker.
- **Takeover pressure that actually builds up.** A per-chat counter (stored in chat metadata) climbs every time the
  inner self speaks, and a ~25-token state line tells the model which stage it is in — teasing, pushing, plotting,
  reaching for the body, or brief control. It never starts at "control"; that has to be earned over dozens of replies.
- **Inner Room.** A separate window where the inner selves are present as voices and presences: they cannot move
  objects, but they can act on you directly — a hand at your face, a touch you feel as a faint phantom pressure —
  and the physical character can answer them (or you) in the same room. It runs on its own tiny prompt and can use
  its own connection profile, so a cheap fast model can carry it.
- **Group chat colors.** Other characters' inner selves get their own palette color, so you can tell who is
  whispering in whose head.
- **Mobile, tablet and desktop.** The editor is a dialog that reflows to a single column on phones, with 16px inputs
  and full-width buttons; the settings drawer stays inside its column.
- **No keys, no dependencies, no build step.** The main chat makes no extra API calls; the Inner Room is the one
  place that makes its own small call, and it never touches the main chat's context.

<img src="docs/editor.png" alt="The Inner Selves editor: Kind, Goal, Rules and Format fields with preview" width="820">
<img src="docs/mobile.png" alt="The same editor on a phone-sized viewport" width="260">

<sub>Screenshots use a lightly edited sample prompt to keep the page clean. The shipped default is the full Inner Selves
ruleset — every field is yours to change.</sub>

## Install

**From the repo** — *Extensions* → *Install Extension* → paste:

```
https://github.com/HakaiGod420/st-inner-selves
```

**Manual** — download [the zip](https://github.com/HakaiGod420/st-inner-selves/releases/latest), unzip it, and drop
the folder into `SillyTavern/public/scripts/extensions/third-party/`. Reload SillyTavern.

Requires **SillyTavern 1.19 or newer** — it relies on the message-formatter hook (`context.messageFormatter.addHook`)
introduced in 1.19. Tested on **1.20.1**.

## Using it

- *Extensions* drawer → **Inner Selves** (or the wand menu → **Inner Selves**).
- **Enabled for all characters** — the master switch. Off means no injection and no marker rendering.
- **Edit kind, goal & rules** — opens the editor: four prompt fields, *Look & injection* (voice color, label,
  injection depth, pressure on/off, pressure per reply), and an *Injected prompt preview* with a live token estimate
  and the pressure that will be sent for the current chat.
- **Takeover pressure** — the switch for the counter; the pill shows this chat's current value and stage.
  **Reset pressure in this chat** zeroes it for the open chat without touching anything else.
- **Open Inner Room** — opens the side scene described below (needs an open character chat).
- **Reset to default** inside the editor restores the default prompt (press Save to keep it). The editor also holds
  the *Inner Room* settings: room connection, context tail, history, reply cap and prompt budget.

Only the fields you edit are stored; everything else follows the extension's defaults.

## Inner Room

<img src="docs/room.png" alt="The Inner Room: Jack's message, narration, Inner Machi in purple italics and Machi's reply" width="760">

A small window, separate from the main chat, where the inner selves get to *do* things instead of only narrating
from inside the character's head. Open it from **Inner Selves → Open Inner Room**.

- **What the room is.** A quiet side scene inside the character's head. Inner selves are present as voices and
  presences: they cannot move objects or change the physical world, but they can interact with you directly in the
  room (touch, lean in, tease — a faint phantom sensation on the skin) and with the physical character. The
  physical character hears them here and can answer, argue, react or stay silent; you can speak and act too.
- **Who talks.** You type a line (or press **Let them act** to wait quietly and let them move). The reply is parsed
  line by line: `[IS Machi] …` renders as the colored inner voice, `[Machi] …` as the physical character's line,
  everything else as narration. Multi-line quotes stay together.
- **Its own connection.** *Room connection* in the editor picks **Main chat connection** or any Connection Manager
  profile. With a profile the room calls that profile directly — `includePreset` and `includeInstruct` are off, so
  the profile's preset prompts are not added — which makes it the natural place for a cheaper or faster model. No
  profile selected, or a profile that fails, falls back to the main chat connection for that turn.
- **Token-smart by design.** Every room call sends one compact system prompt: the room rules, the inner self's
  *Kind* (only that field, not the whole ruleset) and *Goal* (with `{{char}}` / `{{user}}` filled in by the
  extension), plus the last **Main chat lines in context** (default 2) and the last **Room history** turns
  (default 8). Oldest history is dropped first until the prompt fits **Prompt budget** (default 1400 tokens) and the
  reply is capped by **Reply cap** (default 220 tokens). A typical first exchange is ~430 tokens in and ≤220 out.
  The status line under the log shows the estimate for the call that just ran.
- **Per chat.** The room's log lives in that chat's metadata (cap: 80 turns), survives reloads and is separate for
  every chat. **Clear** empties it for the current chat; switching chats closes the room.

<img src="docs/room-settings.png" alt="Inner Room settings inside the editor: connection profile, context tail, history, reply cap and prompt budget" width="760">

## How it works

### The injected block

With default settings the whole thing is one message like this (abridged):

```
[Inner Selves]
Who they are: Inner selves keep the same core personality as their physical counterpart, but they are more
uninhibited, blunt and forward. …
What they want: Every inner self is exclusively and intensely in love with {{user}}. …
How it works: Inner selves have existed alongside their physical counterpart since birth. …
How to write it: … Inner-self lines sit on their own line and start with a marker: [IS {{char}}] …
[Inner self pressure: 62/100 — plot. The inner self is plotting — looking for moments to steer the body toward
{{user}}, tugging at feelings and impulses.]
```

About 1,970 characters at depth 1 (roughly 500–530 tokens at 4 characters per token). The worked examples from the
original card prompt are not sent — the format field explains the marker in three lines, and the model learns from
the first rendered reply. Set depth to 0 if you want it glued to the newest message.

### The marker

The model writes:

```
Machi sets the bag down. Her fingers dig into the paper.
[IS Machi] "Tell him already. He's not going to wait forever."
"Photos? From one of my shows?"
```

The extension's formatter hook rewrites the marker line **before markdown** to the same shape the old card prompt
tried to make the model type:

```html
<span style="color:#d66bff"><i><b>Inner Machi:</b> "Tell him already. He's not going to wait forever."</i></span>
```

- The label is editable (`Inner {name}` by default); the redundant `Inner` prefix is stripped if the model writes
  `[IS Inner Machi]`.
- Markdown emphasis inside the line keeps working; the label is HTML-escaped; the color must be a hex value.
- Bolded markers (`**[IS Machi]**`) and `[IS: Machi]` are accepted. If the model writes a literal colored
  `<span>` instead, it passes through untouched.
- The sanitizer runs after the hook, so the result is clean in every theme.

### Takeover pressure

| Pressure | Stage | What the model is told |
| --- | --- | --- |
| 0–24 | `tease` | whispering in thought — needling, teasing, making its wishes known |
| 25–49 | `push` | openly pushing — arguing harder, bolder demands, small schemes |
| 50–74 | `plot` | plotting — looking for moments to steer the body toward the user |
| 75–99 | `reach` | testing the body's control in fleeting moments |
| 100 | `control` | can briefly seize control during charged moments — always building up |

Every assistant reply that contains an inner-self marker adds **Pressure per reply** (default 2) to the chat's
counter, capped at 100. Zero pressure injects no pressure line at all. The counter lives in the chat's metadata, so
each chat has its own and it survives reloads. Turn the switch off and both the counting and the line disappear.

## Compatibility notes

- **Group chats:** SillyTavern resolves `{{char}}` in the injected block; each inner self's marker uses its own
  name, and any name other than the speaking character's gets a stable palette color.
- **Per-character overrides** are not in 1.1 yet — the prompt is global by design so every character always has an
  inner self. (The editor is the place to make it fit a specific cast.)
- **Inner Room connection profiles** come from SillyTavern's built-in Connection Manager (*Extensions → Connection
  Manager → Create connection profile*). With none selected — or none created — the room uses the main chat
  connection. A profile that errors falls back to the main connection for that turn.
- **Older SillyTavern builds** without `messageFormatter.addHook` will still get the injection, but `[IS Name]`
  markers will show as raw text; the console logs a warning. Update to 1.19+.
- **Disabling** the extension stops rendering as well as injection, so old markers in history show raw until you
  switch it back on. That is intentional — nothing touches messages while it is off.

## Development

```
src/inner.js         pure logic: default prompt blocks, tiers, marker renderer, colors   (no SillyTavern imports)
src/room.js          pure logic: room prompt, token-budgeted request builder, reply parser
index.js             SillyTavern glue: settings, injection, formatter hook, pressure, editor, Inner Room window
settings.html        settings drawer template
modal.html           editor template
room.html            Inner Room window template
style.css            responsive styles (desktop / tablet / phone)
test/inner.test.mjs  53 checks   test/room.test.mjs  69 checks
```

Both test files copy their module to `.mjs` so plain Node can import it. They cover prompt assembly, tier
boundaries, marker parsing (escaping, bolded markers, mid-line brackets, multi-character colors), label templating,
the room rules and cast prompt, the token budget and trim order, the fallback transcript and the room reply parser
(narration grouping, multi-line quotes, unknown brackets).

```bash
node test/inner.test.mjs
node test/room.test.mjs
```

## License

MIT — see [LICENSE](LICENSE). Default prompt text adapted from HakaiGod's own "Inner Selves" character-card
ruleset.
