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
    /** Reply cap in tokens. */
    roomMaxTokens: 220,
    /** Whole-prompt budget in tokens (estimate, 4 chars per token). */
    roomBudget: 1400,
    /** Run the room by itself after every character reply. */
    roomAuto: true,
    /** Show the floating room window when a scene arrives (off by default — scenes render inline). */
    roomShow: false,
    /** Render each scene inside the main chat message it belongs to, as animated HTML. */
    roomInline: true,
    /** Feed a short digest of the latest room scene into the main chat prompt. */
    roomEffect: true,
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
        roomMaxTokens: clampNumber(source.roomMaxTokens, 40, 1000, ROOM_DEFAULTS.roomMaxTokens),
        roomBudget: clampNumber(source.roomBudget, 300, 6000, ROOM_DEFAULTS.roomBudget),
        roomAuto: boolOr(source.roomAuto, ROOM_DEFAULTS.roomAuto),
        roomShow: boolOr(source.roomShow, ROOM_DEFAULTS.roomShow),
        roomInline: boolOr(source.roomInline, ROOM_DEFAULTS.roomInline),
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
