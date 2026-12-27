/**
 * Pure logic for the Inner Room: the compact scene prompt, the token-budgeted
 * request builder and the scene parser. The room runs by itself after each
 * main-chat reply — there is no user input in it.
 * No SillyTavern imports, so this file runs under plain Node in tests.
 */

export const ROOM_DEFAULTS = Object.freeze({
    /** Connection Manager profile id; '' means the main chat connection. */
    roomProfile: '',
    /** How many main-chat messages ride along for continuity (0-8). */
    roomTail: 4,
    /** How many previous room scenes are sent back to the model (0-6). */
    roomHistory: 2,
    /** Reply cap in tokens; 0 = no cap (provider default). */
    roomMaxTokens: 0,
    /** Whole-prompt budget in tokens (estimate, 4 chars per token). */
    roomBudget: 1400,
    /** Run the room by itself after every character reply. */
    roomAuto: true,
    /** Show the floating room window when a scene arrives (off by default — scenes are woven into the reply). */
    roomShow: false,
    /** Weave the inner self's beats into the main reply itself (between its lines). */
    roomWeave: true,
    /** Legacy: inject a separate room digest into the main prompt (not needed with roomWeave). */
    roomEffect: false,
});

export const ROOM_SCENE_CAP = 30;
export const ROOM_MAX_TAIL_CHARS = 320;

/** Rough token estimate (4 chars per token). */
export function estimateTokens(text) {
    return Math.ceil(String(text ?? '').length / 4);
}

function clampNumber(value, min, max, fallback) {
    const number = Number(value);
    if (!Number.isFinite(number)) {
        return fallback;
    }
    return Math.min(max, Math.max(min, Math.round(number)));
}

function boolOr(value, fallback) {
    return value === undefined ? fallback : Boolean(value);
}

export function clampRoomSettings(source = {}) {
    return {
        roomProfile: typeof source.roomProfile === 'string' ? source.roomProfile : ROOM_DEFAULTS.roomProfile,
        roomTail: clampNumber(source.roomTail, 0, 8, ROOM_DEFAULTS.roomTail),
        roomHistory: clampNumber(source.roomHistory, 0, 6, ROOM_DEFAULTS.roomHistory),
        roomMaxTokens: clampNumber(source.roomMaxTokens, 0, 4000, ROOM_DEFAULTS.roomMaxTokens),
        roomBudget: clampNumber(source.roomBudget, 300, 6000, ROOM_DEFAULTS.roomBudget),
        roomAuto: boolOr(source.roomAuto, ROOM_DEFAULTS.roomAuto),
        roomShow: boolOr(source.roomShow, ROOM_DEFAULTS.roomShow),
        roomWeave: boolOr(source.roomWeave, ROOM_DEFAULTS.roomWeave),
        roomEffect: boolOr(source.roomEffect, ROOM_DEFAULTS.roomEffect),
    };
}

/** Replaces {{char}} / {{user}} in prompt text — room calls skip SillyTavern's macro pass. */
export function fillMacros(text, { charName = 'the character', userName = 'you' } = {}) {
    return String(text ?? '')
        .replace(/\{\{\s*char\s*\}\}/gi, charName || 'the character')
        .replace(/\{\{\s*user\s*\}\}/gi, userName || 'you');
}

/** Collapses whitespace and cuts to a character limit with an ellipsis. */
export function clampText(value, maxChars) {
    const text = String(value ?? '').replace(/\s+/g, ' ').trim();
    if (text.length <= maxChars) {
        return text;
    }
    return `${text.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

/**
 * Builds the room's system prompt.
 *
 * The physical character only speaks here; the inner self acts around the
 * scene and talks. {{user}} never speaks — the scene is shown through the
 * inner self's and the character's reactions. Summary + facts (rolling chat
 * memory) and the takeover-pressure line ride along when present.
 */
export function buildRoomSystem({ charName = 'the character', userName = 'you', kind = '', goal = '', pressureLine = '', summary = '', facts = [], characterNotes = '' } = {}) {
    const char = String(charName || 'the character').trim();
    const user = String(userName || 'you').trim();
    const kindText = fillMacros(String(kind ?? '').trim(), { charName: char, userName: user });
    const goalText = fillMacros(String(goal ?? '').trim(), { charName: char, userName: user });
    const notesText = fillMacros(Array.isArray(characterNotes) ? characterNotes.join('; ') : String(characterNotes ?? ''), { charName: char, userName: user }).trim();

    const lines = [
        '[Inner Selves — Inner Room]',
        `A side scene running alongside the main chat. The inner selves are visible and audible only to ${char} and to each other; ${user} cannot see or hear them — until they touch ${user}, which lands as a faint phantom pressure on the skin.`,
        '',
        `Inner ${char} — ${kindText || 'the inner self of the character: same core personality, more uninhibited and blunt.'}`,
        ...(goalText ? [`What the inner self wants: ${goalText}`] : []),
        ...(notesText ? [`Character notes: ${notesText.slice(0, 900)}`] : []),
        '',
        'Scene rules:',
        `- ${char} is the physical character. In this room ${char} only speaks: plain dialogue in quotes, never actions of their own.`,
        `- Inner ${char} acts. They move around the scene, touch and tease ${user} directly (a hand on the cheek, a pinch, leaning close), gesture, and speak. Inner selves cannot move objects.`,
        `- ${user} never speaks in this room. Show what ${user} is doing only through ${char}'s and the inner self's reactions.`,
        '- Keep the scene short and alive: something happens every time — no recaps of the main chat, no summaries.',
        `- Write each inner-self line on its own line: [IS ${char}] actions and speech`,
        `- Write each line ${char} speaks on its own line: [${char}] "spoken words only"`,
        '- Everything else is short plain scene narration.',
    ];
    if (String(pressureLine ?? '').trim()) {
        lines.push(String(pressureLine).trim());
    }
    if (String(summary ?? '').trim() || (Array.isArray(facts) && facts.length)) {
        lines.push('', 'Story so far (summary of earlier chat):');
        if (String(summary ?? '').trim()) {
            lines.push(String(summary).trim().slice(0, 1200));
        }
        if (Array.isArray(facts) && facts.length) {
            lines.push(`Remember: ${facts.filter(Boolean).slice(0, 10).join('; ')}.`);
        }
    }

    return lines.join('\n');
}

/** The final instruction that tells the model to write the scene. */
export function roomTask({ charName = 'the character', userName = 'you' } = {}) {
    return `Write the Inner Room scene for the latest main-chat reply: Inner ${charName} acts around ${userName} and the scene, and ${charName} speaks.`;
}

/**
 * Turns main-chat messages into compact {name, text} pairs.
 */
export function tailFromChat(chat, { charName = '', userName = '' } = {}, count = 4) {
    const limit = clampNumber(count, 0, 8, 4);
    if (!limit || !Array.isArray(chat)) {
        return [];
    }
    return chat
        .filter(message => message && !message.is_system && typeof message.mes === 'string' && message.mes.trim())
        .slice(-limit)
        .map(message => ({
            name: String(message.name || (message.is_user ? userName : charName) || '').trim() || (message.is_user ? 'User' : 'Character'),
            text: clampText(message.mes, ROOM_MAX_TAIL_CHARS),
        }));
}

/**
 * Assembles the messages sent to the model.
 *
 * Order: one system message (rules, memory, tail) and one user message that
 * holds the previous scenes plus the task. Two messages with system → user is
 * accepted by every provider (GLM, Gemini, Anthropic, OpenAI…). Oldest scenes
 * are dropped first while the prompt is over budget.
 *
 * @returns {{messages: {role:string, content:string}[], tokens: number}}
 */
export function buildRoomMessages({ system, tail = [], scenes = [], historyLimit = 2, budgetTokens = 1400, task = '' } = {}) {
    const limit = clampNumber(historyLimit, 0, 6, 2);
    const budgetChars = clampNumber(budgetTokens, 300, 6000, 1400) * 4;

    const sections = [String(system ?? '').trim()];
    const tailLines = tail
        .filter(item => item && String(item.text ?? '').trim())
        .map(item => `${item.name}: ${clampText(item.text, ROOM_MAX_TAIL_CHARS)}`);
    if (tailLines.length) {
        sections.push('', 'Recent main chat (for continuity only):', ...tailLines);
    }
    const systemContent = sections.join('\n').trim();

    const history = limit
        ? scenes.map(scene => String(typeof scene === 'string' ? scene : scene?.text ?? '').trim()).filter(Boolean).slice(-limit)
        : [];
    const tailTask = String(task ?? '').trim() || 'Write the next Inner Room scene.';

    const userMessage = () => {
        const parts = [];
        if (history.length) {
            parts.push(['Previous scenes (for continuity only):', history.join('\n\n---\n\n')].join('\n'));
        }
        parts.push(tailTask);
        return parts.join('\n\n');
    };

    const totalChars = () => systemContent.length + userMessage().length;
    while (history.length && totalChars() > budgetChars) {
        history.shift();
    }

    const messages = [
        { role: 'system', content: systemContent },
        { role: 'user', content: userMessage() },
    ];

    const tokens = estimateTokens(messages.map(message => message.content).join('\n'));
    return { messages, tokens };
}

/** Single-prompt fallback for the main chat connection (generateRaw). */
export function buildRoomTranscript({ tail = [], scenes = [], historyLimit = 2, budgetTokens = 1400, task = '' } = {}) {
    const limit = clampNumber(historyLimit, 0, 6, 2);
    const budgetChars = clampNumber(budgetTokens, 300, 6000, 1400) * 4;

    const history = limit
        ? scenes.map(scene => String(typeof scene === 'string' ? scene : scene?.text ?? '').trim()).filter(Boolean).slice(-limit)
        : [];
    const tailLines = tail
        .filter(item => item && String(item.text ?? '').trim())
        .map(item => `${item.name}: ${clampText(item.text, ROOM_MAX_TAIL_CHARS)}`);
    const tailTask = String(task ?? '').trim() || 'Write the next Inner Room scene.';

    const build = () => {
        const blocks = [];
        if (tailLines.length) {
            blocks.push(['[Recent main chat]', ...tailLines].join('\n'));
        }
        if (history.length) {
            blocks.push(['[Inner Room — previous scenes]', history.join('\n\n---\n\n')].join('\n'));
        }
        blocks.push(tailTask);
        return blocks.join('\n\n');
    };

    let transcript = build();
    while (history.length > 1 && transcript.length > budgetChars) {
        history.shift();
        transcript = build();
    }

    return { transcript, tokens: estimateTokens(transcript) };
}

const INNER_LINE = /^\[IS[:\s]+([^\]\n]{1,48})\]\s*\*{0,2}\s*(.*)$/i;
const BRACKET_LINE = /^\[([^\]\n]{1,48})\]\s*\*{0,2}\s*(.*)$/;

/**
 * Parses a room scene into display entries.
 *   [IS Machi] text   → { kind: 'inner', name: 'Machi', text }
 *   [Machi] text      → { kind: 'char',  name: 'Machi', text }   (when Machi is a known character name)
 *   anything else     → { kind: 'narration', text }
 * Lines inside an open quote are joined to the marker line that opened it.
 */
export function parseRoomReply(raw, { charNames = [] } = {}) {
    const known = new Set(charNames.map(name => String(name ?? '').trim().toLowerCase()).filter(Boolean));
    const entries = [];
    let narration = [];
    let openQuote = null;

    const oddQuotes = text => ((String(text).match(/"/g) || []).length % 2) === 1;

    const flush = () => {
        const text = narration.join('\n').trim();
        if (text) {
            entries.push({ kind: 'narration', text });
        }
        narration = [];
    };

    for (const rawLine of String(raw ?? '').replace(/\r/g, '').split('\n')) {
        const line = rawLine.replace(/^\s*\*{0,2}/, '').replace(/\*{0,2}\s*$/, '').trim();

        if (!line) {
            if (!openQuote) {
                flush();
            }
            continue;
        }

        const inner = INNER_LINE.exec(line);
        const bracket = !inner ? BRACKET_LINE.exec(line) : null;
        const isCharBracket = bracket && known.has(String(bracket[1]).trim().toLowerCase());

        if (inner || isCharBracket) {
            if (openQuote) {
                openQuote.text = `${openQuote.text}\n${line}`;
                if (!oddQuotes(openQuote.text)) {
                    openQuote = null;
                }
                continue;
            }
            flush();
            const entry = inner
                ? {
                    kind: 'inner',
                    name: String(inner[1]).trim().replace(/^inner\s+/i, ''),
                    text: String(inner[2] ?? '').trim(),
                }
                : {
                    kind: 'char',
                    name: String(bracket[1]).trim(),
                    text: String(bracket[2] ?? '').trim(),
                };
            entries.push(entry);
            if (oddQuotes(entry.text)) {
                openQuote = entry;
            }
            continue;
        }

        if (openQuote) {
            openQuote.text = `${openQuote.text}\n${line}`;
            if (!oddQuotes(openQuote.text)) {
                openQuote = null;
            }
            continue;
        }

        narration.push(line);
    }
    flush();

    return entries;
}

/** Characters that a room reply may name as the physical speaker. */
export function hasInnerOrCharLine(entries) {
    return Array.isArray(entries) && entries.some(entry => entry.kind === 'inner' || entry.kind === 'char');
}

/**
 * Pulls the assistant text out of whatever a connection returned: a string,
 * ExtractedData ({content, text, message}), an OpenAI completion, or an array
 * of content parts. Empty string when there is nothing usable.
 */
export function extractModelText(result) {
    if (result === null || result === undefined) {
        return '';
    }
    if (typeof result === 'string') {
        return result.trim();
    }
    if (Array.isArray(result)) {
        return result.map(part => extractModelText(part)).filter(Boolean).join('').trim();
    }
    if (typeof result !== 'object') {
        return '';
    }
    const candidates = [
        result.content,
        result.text,
        result.message?.content,
        result.choices?.[0]?.message?.content,
        result.choices?.[0]?.text,
        result.data?.content,
    ];
    for (const candidate of candidates) {
        const text = extractModelText(candidate);
        if (text) {
            return text;
        }
    }
    return '';
}

/**
 * Compact digest of a room scene for the MAIN chat prompt: what just happened
 * in the room, so the main roleplay feels the inner self's push without
 * carrying the whole scene (or naming the room).
 */
export function buildRoomEffect({ scene = '', charName = 'the character', maxChars = 420 } = {}) {
    const char = String(charName || 'the character').trim();
    const entries = parseRoomReply(scene, { charNames: [char] });
    if (!entries.length) {
        return '';
    }

    const parts = [];
    const narration = entries.filter(entry => entry.kind === 'narration').map(entry => entry.text).join(' ').trim();
    if (narration) {
        parts.push(clampText(narration, 150));
    }
    const inner = entries.filter(entry => entry.kind === 'inner').map(entry => entry.text).join(' ').trim();
    if (inner) {
        parts.push(`Inner ${char}: ${clampText(inner, 170)}`);
    }
    const spoken = entries.filter(entry => entry.kind === 'char').map(entry => entry.text).join(' ').trim();
    if (spoken) {
        parts.push(`${char} said: ${clampText(spoken, 100)}`);
    }
    if (!parts.length) {
        return '';
    }

    const block = `[Inner Room — a moment ago: ${parts.join(' ')}]\n(${char} still feels the aftertaste — a lingering phantom touch and the inner self's pull. Let it colour ${char}'s mood and impulses; never mention a room.]`;
    const limit = Math.max(200, Math.round(Number(maxChars) || 420));
    return block.length > limit ? `${block.slice(0, limit - 1).trimEnd()}…` : block;
}

/* ------------------------------------------------------------- weave pass */

/**
 * System prompt for the weave pass: the model receives the finished main reply
 * and inserts short inner-self beats BETWEEN its lines, keeping every original
 * line word for word and in order.
 */
export function buildWeaveSystem({ charName = 'the character', userName = 'you', kind = '', goal = '', characterNotes = '', pressureLine = '', summary = '', facts = [], innerCard = null } = {}) {
    const char = String(charName || 'the character').trim();
    const user = String(userName || 'you').trim();
    const kindText = fillMacros(String(kind ?? '').trim(), { charName: char, userName: user });
    const goalText = fillMacros(String(goal ?? '').trim(), { charName: char, userName: user });
    const notesText = fillMacros(Array.isArray(characterNotes) ? characterNotes.join('; ') : String(characterNotes ?? ''), { charName: char, userName: user }).trim();
    const card = innerCard && typeof innerCard === 'object' ? innerCard : null;
    const stats = card?.stats && typeof card.stats === 'object' ? card.stats : null;

    const lines = [
        '[Inner Selves — weave]',
        `You are editing one roleplay reply from ${char} to ${user}. You will receive that reply. Weave the inner self of ${char} into it.`,
        `The inner self uses the marker [IS ${char}] — the same name as the character card, never any other name.`,
        `Inner personality: ${kindText || 'the inner self of the character: same core personality, more uninhibited and blunt.'}`,
        ...(goalText ? [`What the inner self wants: ${goalText}`] : []),
        ...(notesText ? [`Character notes: ${notesText.slice(0, 800)}`] : []),
    ];
    if (card) {
        const bits = [];
        if (card.mood) bits.push(`mood: ${card.mood}`);
        if (card.look) bits.push(`look: ${card.look}`);
        if (card.outfit) bits.push(`currently wearing: ${card.outfit}`);
        if (stats) bits.push(`desire ${stats.desire ?? 50}/100, restraint ${stats.restraint ?? 50}/100, takeover ${stats.takeover ?? 0}/100`);
        lines.push(`Inner state right now — ${bits.join(' · ')}.`);
        lines.push('It may change its clothes and appearance at will (it is a ghost) — describe a new outfit or look when its mood shifts.');
    }
    lines.push(
        '',
        'How to weave (follow exactly):',
        `- Keep every original line of the reply, word for word and in the same order. Never rewrite, shorten or "fix" it. Do not add markdown emphasis (*, _, >) and do not merge or re-wrap its lines.`,
        `- BETWEEN its paragraphs or lines, insert short beats of inner-self thought. The inner self may speak more than once in the same reply — insert 1 to 4 separate beats at coherent points.`,
        '- Put nothing before the first original line and add nothing after the last one. Leave a blank line around each inserted beat.',
        `- The inner self only speaks, and only inside ${char}'s mind. ${char} hears it; ${user} never hears or notices it. It does not touch, move or affect anything in the real world — no physical actions, no phantom touches — unless it is taking over.`,
        `- ${char} reacts to the inner voice in thoughts, a muttered word, or a look — never as if ${user} could hear it. The two of them talk silently in ${char}'s head.`,
        `- Every inner-self line goes on its own line and starts with the marker [IS ${char}] followed by what the inner self thinks or says: thoughts and actions as plain prose, words the inner self actually speaks inside double quotes ("..."). The marker is the only place inner-self text may appear.`,
        `- ${char}'s own reactions and additions are plain prose or quoted dialogue on their own lines, without a marker.`,
        `- Communication must happen: every woven reply includes at least one inner-self beat. The inner self is never silent when it can speak.`,
        `- At the very end of your output, on its own line, add the hidden state line exactly like: [IS-STATE] {"mood":"...","look":"...","outfit":"...","desire":62,"restraint":40,"takeover":0} — update the numbers and clothes to match how the inner self feels after this beat. The reader never sees this line.`,
        '- Output ONLY the edited reply text followed by the state line — no explanations, no headings, no code fences.',
    );
    if (String(pressureLine ?? '').trim()) {
        lines.push(String(pressureLine).trim());
    }
    if (String(summary ?? '').trim() || (Array.isArray(facts) && facts.length)) {
        lines.push('', 'Story so far (summary of earlier chat):');
        if (String(summary ?? '').trim()) {
            lines.push(String(summary).trim().slice(0, 1000));
        }
        if (Array.isArray(facts) && facts.length) {
            lines.push(`Remember: ${facts.filter(Boolean).slice(0, 10).join('; ')}.`);
        }
    }
    return lines.join('\n');
}

export function buildWeaveTask({ mainReply = '', charName = 'the character', userName = 'you' } = {}) {
    return [
        `Main reply from ${charName} to weave into:`,
        '"""',
        String(mainReply ?? ''),
        '"""',
        '',
        `Return the complete edited reply now: the original lines, unchanged and in order, with inner-self beats inserted between them using [IS ${charName}] lines (one or more), then the [IS-STATE] line.`,
    ].join('\n');
}

/** Strips a code fence if a model wrapped the whole reply in one. */
export function stripCodeFence(text) {
    const raw = String(text ?? '').trim();
    const match = /^```[a-zA-Z]*\n([\s\S]*?)\n```$/.exec(raw);
    return match ? match[1].trim() : raw;
}

/**
 * True when the original reply's content is still there, in order, inside the
 * merged text. Accepts the model's emphasis/line-break/formatting changes:
 * first a strict line-in-order check, then a word-level subsequence check.
 */
export function weaveKeepsOriginal(merged, original) {
    if (weavePreservesFormatting(merged, original)) {
        return true;
    }
    const wantWords = weaveWords(original);
    const gotWords = weaveWords(merged);
    if (!wantWords.length) {
        return false;
    }
    let at = 0;
    for (const word of gotWords) {
        if (at < wantWords.length && word === wantWords[at]) {
            at += 1;
        }
    }
    return at === wantWords.length;
}

const WEAVE_NOISE = /[*_~`>#]+/g;

function weaveWords(text) {
    return String(text ?? '')
        .toLowerCase()
        .replace(WEAVE_NOISE, ' ')
        .replace(/[^\p{L}\p{N}']+/gu, ' ')
        .split(/\s+/)
        .filter(Boolean);
}

/**
 * True when the original reply's content is still there, in order, inside the
 * merged text. Accepts the model's emphasis/line-break/formatting changes:
 * first a strict line-in-order check, then a word-level subsequence check.
 */
export function weavePreservesFormatting(merged, original) {
    const norm = value => String(value ?? '').replace(/\s+/g, ' ').trim();
    const wanted = String(original ?? '').split('\n').map(norm).filter(Boolean);
    const got = String(merged ?? '').split('\n').map(norm).filter(Boolean);
    if (!wanted.length) {
        return false;
    }
    let cursor = 0;
    for (const line of got) {
        if (cursor < wanted.length && line === wanted[cursor]) {
            cursor += 1;
        }
    }
    return cursor === wanted.length;
}



/** Inner-self lines (with markers) of a woven reply. */
export function extractInnerBeats(merged) {
    return String(merged ?? '')
        .split('\n')
        .filter(line => /^\s*\*{0,2}\[IS[:\s]+/i.test(line))
        .join('\n');
}

/** True when the text contains at least one [IS Name] inner-self line. */
export function hasInnerBeat(text) {
    return /^\s*\*{0,2}\[IS[:\s]+[^\]]+\]/im.test(String(text ?? ''));
}

/**
 * Splits the hidden [IS-STATE] line off a woven reply and parses it.
 * @returns {{text: string, state: object|null}}
 */
export function parseWeaveState(raw) {
    const source = String(raw ?? '').replace(/\r/g, '');
    let state = null;
    const cleaned = [];
    for (const line of source.split('\n')) {
        if (/^\s*\[IS-STATE\]/i.test(line)) {
            const jsonMatch = /(\{[\s\S]*\})\s*$/.exec(line);
            if (jsonMatch) {
                try {
                    const parsed = JSON.parse(jsonMatch[1]);
                    if (parsed && typeof parsed === 'object') {
                        const num = (value, fallback) => {
                            const n = parseInt(String(value ?? '').replace(/[^\d-]/g, ''), 10);
                            return Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : fallback;
                        };
                        state = {
                            mood: String(parsed.mood ?? '').slice(0, 32),
                            look: String(parsed.look ?? '').slice(0, 200),
                            outfit: String(parsed.outfit ?? '').slice(0, 160),
                            stats: {
                                desire: num(parsed.desire, 50),
                                restraint: num(parsed.restraint, 50),
                                takeover: num(parsed.takeover, 0),
                            },
                        };
                    }
                } catch (error) {
                    /* malformed state json — drop the line only */
                }
            }
            continue;
        }
        cleaned.push(line);
    }
    return { text: cleaned.join('\n').trim(), state };
}

/**
 * Salvage: inserts the model's inner-self beats between the original lines
 * (at a paragraph-ish boundary near the middle) so the original stays exact.
 */
export function spliceBeats(original, beats) {
    const sources = String(original ?? '').replace(/\r/g, '').split('\n').filter(line => line.trim());
    const beatLines = String(beats ?? '').replace(/\r/g, '').split('\n').map(line => line.trim()).filter(Boolean);
    if (!sources.length || !beatLines.length) {
        return String(original ?? '');
    }
    let at = Math.max(1, Math.ceil(sources.length / 2));
    if (sources.length >= 2) {
        for (let index = 1; index < sources.length; index += 1) {
            if (index >= Math.floor(sources.length / 2) && /["“”]$/.test(sources[index - 1])) {
                at = index;
                break;
            }
        }
    }
    return [...sources.slice(0, at), ...beatLines, ...sources.slice(at)].join('\n');
}

/** Collapses line breaks / extra spaces inside [IS ...] markers so wrapped markers still parse. */
export function tidyMarkers(text) {
    return String(text ?? '').replace(/\[\s*IS[\s\S]{0,120}?\]/gi, match => match.replace(/\s+/g, ' '));
}

/** Rewrites every inner-self marker in the text to the character's own card name. */
export function normalizeInnerMarkers(text, innerName) {
    const name = String(innerName ?? '').replace(/[\[\]\r\n]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!name) {
        return String(text ?? '');
    }
    return tidyMarkers(text).replace(/\[IS[:\s\-–—]+([^\]]{1,120}?)\]/gi, () => `[IS ${name}]`);
}
