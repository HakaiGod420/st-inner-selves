<div align="center">

# Inner Selves

**Every character gets a voice in their head — and it gets its own room.**

[![SillyTavern](https://img.shields.io/badge/SillyTavern-1.19-2f3640?style=flat-square)](https://github.com/SillyTavern/SillyTavern)
[![version](https://img.shields.io/badge/version-3.0.0-2f3640?style=flat-square)](https://github.com/HakaiGod420/st-inner-selves/releases)
[![license](https://img.shields.io/badge/license-MIT-2f3640?style=flat-square)](LICENSE)

<img src="docs/room.png" alt="A main chat reply with the Inner Room scene rendered inline underneath: narration, Inner Machi in purple italics and Machi speaking" width="880">

</div>

---

## What it is

The main chat stays clean: the character talks, acts and remembers. Their inner self lives in the **Inner Room** — a
floating side window that runs by itself after every reply, where the inner self moves around the scene, touches you
and speaks while the physical character can only speak back. Old chat is folded into a running **memory** so long
stories keep their facts without carrying every message. A **from-card** builder writes a tailored inner self for any
character card.

## What it does

- **Inner Room, automatic, inside the reply.** After every character reply a short side scene is written and rendered
  *inside that same main-chat message* as an animated HTML block (styled card, staggered fade-in lines; class names
  start with `note-` so SillyTavern's sanitizer keeps them). Narration, `Inner <name>:` actions and speech in color, and
  the physical character's dialogue. No popup, nothing to click, no typing from you. **Redo scene** and **Clear** live
  in the drawer/editor; the old floating window is still available with *Show the floating room window too* (draggable,
  remembers its position).
- **The room feeds the main chat.** Every scene leaves a short digest — narration, the inner self's line, what the
  character said — injected into the main prompt at depth 1 as a lingering aftertaste: the character feels the phantom
  touch and the inner self's pull without the roleplay naming any room. Toggle: *Room scenes affect the main chat*.
- **The main chat stays normal.** Inner voices are off in the main prompt by default, so roleplay is not flooded with
  thoughts. A **classic mode** switch brings the old behaviour back: inner-self rules injected at depth + `[IS Name]`
  lines rendered in color inside the main chat.
- **Chat memory.** Old messages are summarized into one running summary with a short list of facts, using the room's
  cheap connection. The compact block is injected into the main prompt (`[Story memory — earlier chat, summarized]`)
  so the model knows what happened earlier in a few dozen tokens. Summarize every N messages, keep the newest N
  verbatim, tune the length; **Summarize now** in the drawer, and the readout shows `X/Y msgs summarized`.
- **Build inner self from card.** For any character, one click asks the room connection to read the card (description,
  personality, scenario, greeting, examples) and write a tailored **Kind**, **Goal** and **Character notes** for that
  character alone. It also runs **by itself on the first message** you send to a character that has no override yet
  (*Build inner self from card on first message*). Overrides are stored per character; every other character keeps the
  global inner self.
- **Your prompt, editable.** *Kind*, *Goal*, *Rules* and *Format* are plain fields. The shipped default is the full
  adult Inner Selves ruleset, and `{{char}}` / `{{user}}` stay as macros — the extension fills them where needed.
- **Cheap model friendly.** Room scenes, summaries and card builds all use one chosen **Connection Manager profile**
  (or the main connection if none). Profile calls skip the preset/instruct prompts, so a small fast model can carry
  all of it without touching the main chat's context.
- **Token-smart.** Room calls send one compact system prompt (room rules + Kind/Goal + optional notes, pressure line
  and memory when present), the newest few main-chat lines and at most a couple of previous scenes; oldest is trimmed
  to the prompt budget. Reply cap and budget are adjustable and the status line shows the last estimate.
- **Mobile, tablet, desktop.** The room docks bottom-right on desktop and becomes a bottom sheet on phones; the editor
  reflows to one column with 16px inputs.
- **No keys, no dependencies, no build step.**

<img src="docs/chat.png" alt="Main chat with no inner-voice markup — the roleplay stays clean" width="820">
<img src="docs/forge.png" alt="Build inner self from card: tailored Kind, Goal and Character notes for one character" width="820">
<img src="docs/room-settings.png" alt="Inner Room settings: connection profile, context lines, previous scenes, reply cap, prompt budget" width="820">

<sub>Screenshots use a lightly edited sample prompt to keep the page clean. The shipped default is the full Inner Selves
ruleset — every field is yours to change.</sub>

## Install

**From the repo** — *Extensions* → *Install Extension* → paste:

```
https://github.com/HakaiGod420/st-inner-selves
```

**Manual** — download [the zip](https://github.com/HakaiGod420/st-inner-selves/releases/latest), unzip it, and drop
the folder into `SillyTavern/public/scripts/extensions/third-party/`. Reload SillyTavern.

Requires **SillyTavern 1.19 or newer** (tested on 1.20.1). The classic main-chat mode relies on the message-formatter
hook introduced in 1.19.

## Using it

*Extensions* drawer → **Inner Selves**:

- **Enabled** — master switch.
- **Open Inner Room** — shows the floating room (docks bottom-right; bottom sheet on mobile).
- **Edit kind, goal & rules** — the editor: Kind, Goal, Rules, Format; *Look & injection* (classic-mode color, label,
  depth, pressure); **This character** (custom toggle, **Build inner self from card**, Character notes); *Inner Room*
  (connection, main-chat lines in context, previous scenes, reply cap, prompt budget); *Chat memory* (every N, keep
  newest N, summary length, inject toggle); and a live *Injected prompt preview*.
- **Run the room after each reply** / **Show the room when a scene arrives** — auto-run and auto-show.
- **Summarize old chat (memory)** + readout + **Summarize now**.
- **Show inner voices in the main chat (classic)** — opt-in main-chat injection and `[IS Name]` rendering.
- **Takeover pressure** + readout + **Reset pressure in this chat** — the counter now advances with each room scene
  (or with inner markers in classic mode) and is shown to the room model as a short stage line.

Also in the wand menu (opens the editor).

## The Inner Room

- **What happens:** after each assistant reply the extension queues one scene for that message. A scene is a short
  roleplay beat: narration, `[IS Machi]` lines (actions and speech — the inner self moving through the scene, touching
  and teasing you) and `[Machi]` lines (the physical character — dialogue only). Replies are parsed line by line;
  multi-line quotes stay with their marker; unknown brackets stay narration. With *Show scenes inside the main chat*
  (default on) the scene is injected into that message's rendered HTML by the message-formatter hook — the raw chat
  text stays clean, and the message is re-rendered as soon as the scene arrives. If you prefer a separate window, turn
  on *Show the floating room window too*.
- **Where it lives:** scenes are stored per chat in chat metadata (cap 30 scenes; up to 8 shown, last 2 sent back to
  the model for continuity). Switching chats re-renders the room; **Clear** empties it for the open chat; **Redo scene**
  rewrites the scene for the latest reply.
- **How it is called:** *Room connection* = main chat connection, or any Connection Manager profile. Profile calls use
  `ConnectionManagerRequestService.sendRequest(profileId, messages, maxTokens, { includePreset: false,
  includeInstruct: false })`; if a profile errors or returns nothing, that turn falls back to the main connection. An
  empty reply (a reasoning model can spend the whole small cap on thoughts) is retried once with a doubled cap before
  the fallback, and the reply extractor accepts strings, `{content}`, `{text}`, `message.content`, OpenAI
  `choices[0].message.content` and content-part arrays.
- **Provider compatibility:** room, summary and card-build requests are always exactly one `system` + one `user`
  message (previous scenes ride inside the user message), so strict providers such as GLM/Zhipu, Gemini and Anthropic
  accept them; a cap rejected as too small is retried larger.
- **Placement:** the dock is positioned with explicit pixel coordinates, so it stays on screen on tablets and in
  SillyTavern's mobile layout (whose transformed `<html>` breaks plain `bottom/right` fixed anchoring). Dragging the
  header moves it; the position is saved in settings and clamped to the viewport on resize. Phones (≤700px) get the
  bottom sheet instead and dragging is disabled there.
- **Token shape:** system prompt (rules + Kind + Goal + notes + pressure + memory) → one assistant message with the
  kept previous scenes → one user instruction to write the scene. Tail (main chat lines) rides inside the system
  message. Budget trimming drops the oldest scenes first. Measured with a light model: first scene ≈ 545 prompt
  tokens → 219 completion tokens at the 220 cap; with four tail lines and one prior scene ≈ 830 in.

## Chat memory

- **When:** after each room scene (and on **Summarize now**) the extension checks whether at least *every N* messages
  past the summarized point are eligible (everything except the newest *keep* messages). If so it folds them into the
  running summary.
- **What it sends:** the previous summary, the previous facts and the new messages as compact `Name: text` lines — each message that has a room scene also carries `[Inner Room: …]` so the memory keeps what the inner self did.
  The model must answer in `SUMMARY:` / `FACTS:` format; parsing tolerates missing labels, `-`, `*`, `•` and numbered
  facts, and caps facts at 12.
- **What it stores:** `chat metadata → innerSelves.memory = { text, facts, upto, updatedAt }`. `upto` is how many of
  the oldest usable messages are already folded in, so each pass only sends what is new.
- **What it injects:** when *Inject memory into the main prompt* is on, `setExtensionPrompt('st-inner-selves-memory',
  block, IN_CHAT, depth 2)` adds a compact block: the summary plus `Remember: fact; fact; fact.` — trimmed to the
  token limit. Measured: 282-char summary + 3 facts ≈ 117 tokens.

## Build inner self from card

**This character → Build inner self from card** reads the active card (name, description ≤1800 chars, personality,
scenario, greeting, example dialogue) and asks the room connection for:

- `KIND:` how this character's inner self behaves and speaks,
- `GOAL:` what it wants for them and `{{user}}`,
- `NOTES:` 3–6 lines of things a scene writer must remember.

The result is saved as a per-character override (`characterOverrides[avatar]`), switches on *Use a custom inner self
for this character*, and feeds the room prompt (notes included). Global fields stay untouched for all other
characters; **Use global defaults** clears the override. The reply parser is tolerant (bare text becomes the Kind,
bullets of any style accepted, notes capped at 8).

## Classic mode (main-chat inner voices)

Turn on *Show inner voices in the main chat*. The old ruleset is injected at depth (configurable 0–20) and `[IS Name]`
lines are rendered in the main chat as the colored italic `Inner Name:` label, in history and swipes too. `Kind` and
`Goal` come from the per-character override when one exists, otherwise the global fields. Takeover pressure then
counts inner markers in the main reply. Off by default.

## Compatibility notes

- **Connection Manager** is built into SillyTavern; profiles live under *Extensions → Connection Manager → Create
  connection profile*. Nothing extra to install.
- **Group chats:** classic mode resolves `{{char}}` in the injected block and other names get palette colors in the
  room; per-character overrides follow the open character.
- **Older SillyTavern builds** without `messageFormatter.addHook` still get the room and memory; only classic-mode
  colored rendering needs 1.19+.
- **Disabling** stops new scenes, summaries and injection. Existing room scenes and memory stay in the chat metadata.

## Development

```
src/inner.js    pure logic: default prompt blocks, tiers, marker renderer, colors       (no SillyTavern imports)
src/room.js     pure logic: room scene prompt, token-budgeted request, scene parser
src/memory.js   pure logic: summary scheduling, summary prompt/parser, memory injection
src/forge.js    pure logic: card field reader, from-card prompt/parser
index.js        SillyTavern glue: settings, overrides, room dock, memory, forge, classic injection, editor
settings.html / modal.html / room.html / style.css
test/inner.test.mjs (53)  room.test.mjs (86)  memory.test.mjs (39)  forge.test.mjs (20)
```

```bash
node test/inner.test.mjs && node test/room.test.mjs && node test/memory.test.mjs && node test/forge.test.mjs
```

## License

MIT — see [LICENSE](LICENSE). Default prompt text adapted from HakaiGod's own "Inner Selves" character-card
ruleset.
