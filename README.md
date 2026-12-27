<div align="center">

# Inner Selves

**Every character gets a voice in their head — and it gets its own room.**

[![SillyTavern](https://img.shields.io/badge/SillyTavern-1.19-2f3640?style=flat-square)](https://github.com/SillyTavern/SillyTavern)
[![version](https://img.shields.io/badge/version-5.2.0-2f3640?style=flat-square)](https://github.com/HakaiGod420/st-inner-selves/releases)
[![license](https://img.shields.io/badge/license-MIT-2f3640?style=flat-square)](LICENSE)

<img src="docs/room.png" alt="A main chat reply with inner-self beats woven between its lines: Inner Mira in purple italics, the character answering, then the reply continuing" width="880">

</div>

---

## What it is

The main chat stays one clean roleplay: the character talks, acts and remembers — and between the lines of every reply
their inner self slips in as a styled, animated beat: a small tinted bubble with its own name, colour and mood, touching
you as a faint phantom pressure while the character answers. No popup, no separate window. Old chat is folded into a running **memory** so long
stories keep their facts without carrying every message. A **from-card** builder writes a tailored inner self for any
character card.

## What it does

- **The inner self is woven into each reply.** After the main response is generated, a second pass (your cheap
  connection) receives that finished reply and inserts short inner-self beats **between its lines** — a paragraph
  happens, the inner self speaks and reaches out, the character answers and acts, then the original reply continues.
  The woven text replaces the main message itself and reads as one continuous roleplay; inner-self lines are marked
  `[IS <CardName>]` — always rewritten to the character card's own name, never an AI-invented label — and drawn by the message-formatter hook as a
  compact animated bubble (`note-is-beat`: tinted gradient, accent border, ✦ name header, colored italic `Inner Mira:`
  line, staggered fade-in) sitting between the prose paragraphs, not pasted into the text. Tolerates markdown wrappers
  (`**`, `_`, `>`) around markers and markers mid-line. There is no popup, no floating dock, nothing to click. While the second pass runs, the message shows a small animated pill — *Weaving inner self* with pulsing dots
  (`docs/weaving.png`) — that vanishes when the woven text lands. Every original line is kept word for word — a weave
  that rewrites the reply is retried once; acceptance is tolerant of emphasis, punctuation and line re-wrapping
  (word-in-order check), and if the model still alters the text its inner beats are spliced into the untouched
  original at a paragraph boundary (a small info toast says so).
- **The inner self gets its own mini card.** On first build (or first message) the card is generated: current **mood**,
  **look** and **outfit** (it is a ghost and reshapes clothes/appearance at will), and three stats — **desire**,
  **restraint**, **takeover** (0–100). The marker and label always use the SillyTavern character card's name
  (`[IS Daisy]` → `Inner Daisy:`), whichever name the card has. Each woven
  reply ends with a hidden `[IS-STATE]` line that updates mood/outfit/stats; the card shown in the editor reflects it.
- **Mind-only voice.** The inner self only speaks, and only inside the character's head — the character hears it, the
  user never does. It does not touch or move anything in the real world; only a takeover gives it physical influence.
  It can speak several times in one reply (1–4 separate beats, each in its own bubble, all inside the same message);
  words it actually says (in double quotes) are drawn in the theme's spoken-dialogue colour, while its thoughts and
  actions stay grey italic — and the character answers in thoughts, a mutter or a look. The original reply's own
  formatting is never touched: a weave is accepted only if every original line is copied exactly, otherwise the
  model's beats are spliced into the untouched original. Every woven
  reply must include at least one beat; it does not go silent while it has something to say. Markers wrapped across
  lines or decorated with markdown are still parsed, and stray/truncated markers never show as raw text.
- **No small token cap for inner calls.** Room cap `0` = none: inner calls ask for 4096 tokens and retry at 8192 when the
  reply comes back empty (reasoning models often need head-room for thoughts plus the answer), which also keeps
  Anthropic-style providers happy since they require `max_tokens`. A provider that rejects the cap is retried with a
  larger/smaller one; a reply that is only reasoning text is used as a last resort. Chat summaries keep their own length.
- **Thinking-model friendly.** Each connection profile is tried first without its preset, then with the profile's own
  preset (which carries reasoning/thinking settings) before falling back to the main connection; every failed attempt
  logs the provider's exact error to the browser console.
- **Your prompt, editable.** *Kind*, *Goal*, *Rules* and *Format* are plain fields. The shipped default is the full
  adult Inner Selves ruleset, and `{{char}}` / `{{user}}` stay as macros — the extension fills them where needed.
- **Cheap model friendly.** Room scenes, summaries and card builds all use one chosen **Connection Manager profile**
  (or the main connection if none). Profile calls skip the preset/instruct prompts, so a small fast model can carry
  all of it without touching the main chat's context.
- **Token-smart.** Room calls send one compact system prompt (room rules + Kind/Goal + optional notes, pressure line
  and memory when present), the newest few main-chat lines and at most a couple of previous scenes; oldest is trimmed
  to the prompt budget. Reply cap and budget are adjustable and the status line shows the last estimate.
- **Mobile, tablet, desktop.** Beats flow with the message, so layouts just work everywhere; the editor reflows to one
  column with 16px inputs.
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
  text stays clean, and the message is re-rendered as soon as the scene arrives.
- **Where it lives:** scenes are stored per chat in chat metadata (cap 30 scenes; up to 8 shown, last 2 sent back to
  the model for continuity). The floating dock is gone; scenes still restore with **Clear** in the drawer; **Redo**
  rewrites the scene for the latest reply.
- **How it is called:** *Room connection* = main chat connection, or any Connection Manager profile. Profile calls use
  `ConnectionManagerRequestService.sendRequest(profileId, messages, maxTokens, { includePreset: false,
  includeInstruct: false })`; if a profile errors or returns nothing, that turn falls back to the main connection. An
  empty reply (a reasoning model can spend the whole small cap on thoughts) is retried once with a doubled cap before
  the fallback, and the reply extractor accepts strings, `{content}`, `{text}`, `message.content`, OpenAI
  `choices[0].message.content` and content-part arrays.
- **Provider compatibility:** every inner call is exactly one `system` + one `user` message, so strict providers (GLM/Zhipu, Gemini, Anthropic…) accept them. Room connections pick the profile's API type: text-completion profiles get a plain prompt with their instruct preset, chat profiles first try without preset/instruct and then with the profile's preset as a fallback; if the profile still fails the main chat connection is used and a toast says so.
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
index.js        SillyTavern glue: settings, overrides, weave, beat HTML renderer, memory, forge, editor
settings.html / modal.html / style.css
test/inner.test.mjs (53)  room.test.mjs (128)  memory.test.mjs (39)  forge.test.mjs (25)
```

```bash
node test/inner.test.mjs && node test/room.test.mjs && node test/memory.test.mjs && node test/forge.test.mjs
```

## License

MIT — see [LICENSE](LICENSE). Default prompt text adapted from HakaiGod's own "Inner Selves" character-card
ruleset.
