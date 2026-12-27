/**
 * Pure logic for the Inner Room: the compact system prompt, the token-budgeted
 * request builder and the reply parser. No SillyTavern imports, so this file
 * runs under plain Node in tests (see test/room.test.mjs).
 */

export const ROOM_DEFAULTS = Object.freeze({
    /** Connection Manager profile id; '' means the main chat connection. */
    roomProfile: '',
    /** How many main-chat messages ride along for continuity (0-8). */
    roomTail: 2,
    /** How many previous room turns are sent back to the model (0-24). */
    roomHistory: 8,
    /** Reply cap in tokens. */
    roomMaxTokens: 220,
    /** Whole-prompt budget in tokens (estimate, 4 chars per token). */
    roomBudget: 1400,
});

export const ROOM_HISTORY_CAP = 40;
export const ROOM_MAX_TAIL_CHARS = 320;

/** Rough token estimate (4 chars per token) — same as the editor preview. */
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

export function clampRoomSettings(source = {}) {
    return {
        roomProfile: typeof source.roomProfile === 'string' ? source.roomProfile : ROOM_DEFAULTS.roomProfile,
        roomTail: clampNumber(source.roomTail, 0, 8, ROOM_DEFAULTS.roomTail),
        roomHistory: clampNumber(source.roomHistory, 0, 24, ROOM_DEFAULTS.roomHistory),
        roomMaxTokens: clampNumber(source.roomMaxTokens, 40, 1000, ROOM_DEFAULTS.roomMaxTokens),
        roomBudget: clampNumber(source.roomBudget, 300, 6000, ROOM_DEFAULTS.roomBudget),
    };
}

/** Replaces {{char}} / {{user}} in prompt text ourselves — room calls do not go through SillyTavern's macro pass. */
export function fillMacros(text, { charName = 'the character', userName = 'you' } = {}) {
    return String(text ?? '')
        .replace(/\{\{\s*char\s*\}\}/gi, charName || 'the character')
        .replace(/\{\{\s*user\s*\}\}/gi, userName || 'you');
}

/**
 * Builds the room's system prompt. Short on purpose: the kind and goal blocks
 * carry the voice, the rest only teaches the room's rules and output shape.
 */
export function buildRoomSystem({ charName = 'the character', userName = 'you', kind = '', goal = '' } = {}) {
    const char = String(charName || 'the character').trim();
    const user = String(userName || 'you').trim();
    const kindText = fillMacros(String(kind ?? '').trim(), { charName: char, userName: user });
    const goalText = fillMacros(String(goal ?? '').trim(), { charName: char, userName: user });

    const lines = [
        '[Inner Selves — Inner Room]',
        `A quiet side scene inside ${char}'s head, separate from the main chat. The inner selves are present here as voices and presences, and can act directly on ${user} and ${char}.`,
        '',
        `Inner ${char} — ${kindText || 'the inner self of the character: same core personality, more uninhibited and blunt.'}`,
        ...(goalText ? [`What the inner self wants: ${goalText}`] : []),
        '',
        'Room rules:',
        `- Inner selves cannot move objects or change the physical world, but they can touch, tease and interact with ${user} directly in the room — their touch is a faint phantom sensation on the skin — and with ${char}.`,
        `- ${char} is here too: ${char} hears the inner self in the room and can answer, argue, react, or stay silent.`,
        `- ${user} can speak and act in the room as well.`,
        `- Write each inner-self line on its own line, starting with: [IS ${char}] `,
        `- Write ${char}'s own words and actions on their own line, starting with: [${char}] `,
        '- Everything else is plain narration.',
        '- Keep replies short — a few lines or paragraphs. Stay in character and keep the inner self active.',
    ];

    return lines.join('\n');
}

/**
 * Turns the main chat tail messages into compact {name, text} pairs.
 * @param {Array<{name?:string, is_user?:boolean, is_system?:boolean, mes?:string}>} chat
 * @param {{charName?:string, userName?:string}} names
 * @param {number} count
 */
export function tailFromChat(chat, { charName = '', userName = '' } = {}, count = 2) {
    const limit = clampNumber(count, 0, 8, 2);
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

/** Collapses whitespace and cuts to a character limit with an ellipsis. */
export function clampText(value, maxChars) {
    const text = String(value ?? '').replace(/\s+/g, ' ').trim();
    if (text.length <= maxChars) {
        return text;
    }
    return `${text.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

/**
 * Assembles the messages sent to the model.
 *
 * Order: system (with the compact main-chat tail appended) → the last
 * `historyLimit` room turns → the new user line. Oldest history is dropped
 * first while the whole prompt is over `budgetTokens`.
 *
 * @returns {{messages: {role:string, content:string}[], tokens: number}}
 */
export function buildRoomMessages({ system, tail = [], turns = [], userText = '', historyLimit = 8, budgetTokens = 1400 } = {}) {
    const limit = clampNumber(historyLimit, 0, 24, 8);
    const budgetChars = clampNumber(budgetTokens, 300, 6000, 1400) * 4;

    const sections = [String(system ?? '').trim()];
    const tailLines = tail
        .filter(item => item && String(item.text ?? '').trim())
        .map(item => `${item.name}: ${clampText(item.text, ROOM_MAX_TAIL_CHARS)}`);
    if (tailLines.length) {
        sections.push('', 'Recent main-chat context (for continuity only):', ...tailLines);
    }
    const systemContent = sections.join('\n').trim();

    const history = limit
        ? turns
            .slice(-limit)
            .filter(turn => turn && (turn.role === 'user' || turn.role === 'assistant') && String(turn.text ?? '').trim())
            .map(turn => ({ role: turn.role, content: String(turn.text) }))
        : [];

    const input = String(userText ?? '').trim() || '(no message)';

    const totalChars = () => systemContent.length + history.reduce((sum, item) => sum + item.content.length, 0) + input.length;
    while (history.length > 1 && totalChars() > budgetChars) {
        history.shift();
    }

    const messages = [{ role: 'system', content: systemContent }, ...history, { role: 'user', content: input }];
    const tokens = estimateTokens(messages.map(message => message.content).join('\n'));
    return { messages, tokens };
}

/**
 * Single-prompt fallback (main chat connection via generateRaw): flattens the
 * same material into one transcript the model can pick up from.
 */
export function buildRoomTranscript({ tail = [], turns = [], userText = '', historyLimit = 8, budgetTokens = 1400, userName = 'you' } = {}) {
    const limit = clampNumber(historyLimit, 0, 24, 8);
    const budgetChars = clampNumber(budgetTokens, 300, 6000, 1400) * 4;
    const input = String(userText ?? '').trim() || '(no message)';

    const history = limit
        ? turns
            .slice(-limit)
            .filter(turn => turn && (turn.role === 'user' || turn.role === 'assistant') && String(turn.text ?? '').trim())
            .map(turn => (turn.role === 'user' ? `${userName}: ${turn.text}` : String(turn.text)))
        : [];

    const tailLines = tail
        .filter(item => item && String(item.text ?? '').trim())
        .map(item => `${item.name}: ${clampText(item.text, ROOM_MAX_TAIL_CHARS)}`);

    const build = () => {
        const blocks = [];
        if (tailLines.length) {
            blocks.push(['[Recent main chat]', ...tailLines].join('\n'));
        }
        if (history.length) {
            blocks.push(['[Inner Room so far]', ...history].join('\n'));
        }
        blocks.push(`${userName}: ${input}`);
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
 * Parses a room reply into display entries.
 *   [IS Machi] text   → { kind: 'inner', name: 'Machi', text }
 *   [Machi] text      → { kind: 'char',  name: 'Machi', text }   (when Machi is a known character name)
 *   anything else     → { kind: 'narration', text }
 */
export function parseRoomReply(raw, { charNames = [] } = {}) {
    const known = new Set(charNames.map(name => String(name ?? '').trim().toLowerCase()).filter(Boolean));
    const entries = [];
    let narration = [];
    /** A marker line whose quote is still open keeps swallowing plain lines. */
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
