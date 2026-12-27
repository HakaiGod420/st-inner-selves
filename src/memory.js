/**
 * Pure logic for rolling chat memory: decides when old messages get summarized,
 * builds the summarizer request, parses its reply and renders the compact block
 * injected into the main prompt. No SillyTavern imports.
 */

export const MEMORY_DEFAULTS = Object.freeze({
    /** Summarize old chat messages into a running memory block. */
    memoryEnabled: true,
    /** Fold new messages into the summary once this many piled up. */
    memoryEvery: 8,
    /** Never summarize the newest N messages — they go to the model verbatim. */
    memoryKeepRecent: 6,
    /** Target length of the summary text (tokens). */
    memoryMaxTokens: 200,
    /** Inject the memory block into the main chat prompt. */
    memoryInject: true,
});

function clampNumber(value, min, max, fallback) {
    const number = Number(value);
    if (!Number.isFinite(number)) {
        return fallback;
    }
    return Math.min(max, Math.max(min, Math.round(number)));
}

export function clampMemorySettings(source = {}) {
    return {
        memoryEnabled: source.memoryEnabled === undefined ? MEMORY_DEFAULTS.memoryEnabled : Boolean(source.memoryEnabled),
        memoryEvery: clampNumber(source.memoryEvery, 2, 60, MEMORY_DEFAULTS.memoryEvery),
        memoryKeepRecent: clampNumber(source.memoryKeepRecent, 0, 40, MEMORY_DEFAULTS.memoryKeepRecent),
        memoryMaxTokens: clampNumber(source.memoryMaxTokens, 60, 800, MEMORY_DEFAULTS.memoryMaxTokens),
        memoryInject: source.memoryInject === undefined ? MEMORY_DEFAULTS.memoryInject : Boolean(source.memoryInject),
    };
}

/**
 * Decides whether a summary pass is due.
 * `upto` is the number of the oldest usable messages already folded into the
 * summary; messages [0, total - keepRecent) are eligible for summarization.
 * @returns {{from:number, to:number}|null}
 */
export function needsSummary({ total = 0, upto = 0, keepRecent = 6, every = 8 } = {}) {
    const usable = Math.max(0, Math.round(Number(total) || 0));
    const done = Math.max(0, Math.min(usable, Math.round(Number(upto) || 0)));
    const eligible = Math.max(0, usable - clampNumber(keepRecent, 0, 40, 6));
    const pending = eligible - done;
    if (pending < Math.max(2, clampNumber(every, 2, 60, 8))) {
        return null;
    }
    return { from: done, to: eligible };
}

/** One compact chat line for the summarizer: "Name: text" cut to a limit. */
export function summaryLine(message, { charName = '', userName = '', maxChars = 600 } = {}) {
    const text = String(message?.mes ?? '').replace(/\s+/g, ' ').trim();
    const name = String(message?.name || (message?.is_user ? userName : charName) || (message?.is_user ? 'User' : 'Character')).trim();
    const cut = text.length > maxChars ? `${text.slice(0, maxChars - 1).trimEnd()}…` : text;
    return `${name}: ${cut}`;
}

/**
 * Builds the two prompts for one summarization pass.
 * @returns {{system: string, prompt: string}}
 */
export function buildSummaryRequest({ prevSummary = '', prevFacts = [], lines = [], maxTokens = 200, charName = 'the character', userName = 'user' } = {}) {
    const words = Math.max(40, Math.round(clampNumber(maxTokens, 60, 800, 200) * 0.75));
    const facts = (Array.isArray(prevFacts) ? prevFacts : []).filter(Boolean);

    const system = [
        'You keep a running memory for a long roleplay chat between ' + charName + ' and ' + userName + '.',
        'You receive the previous memory and the newest messages. Merge them into one updated memory.',
        'Keep what matters for future scenes: who did and said what, relationships and feelings, promises, secrets, plans, conflicts, injuries, items, places, and any change in how the character acts toward ' + userName + '.',
        'Drop small talk, repetition and wording. Write in plain third person, present tense. Never invent anything.',
        `Write at most ${words} words for the summary and at most 10 facts.`,
        'Reply with exactly this format and nothing else:',
        'SUMMARY:',
        '<the updated summary>',
        'FACTS:',
        '- <short fact>',
        '- <short fact>',
    ].join('\n');

    const prompt = [
        'Previous summary:',
        String(prevSummary || '').trim() || '(none yet — this is the first pass)',
        '',
        'Previous facts:',
        facts.length ? facts.map(fact => `- ${fact}`).join('\n') : '(none yet)',
        '',
        'New messages:',
        lines.length ? lines.join('\n') : '(none)',
    ].join('\n');

    return { system, prompt };
}

/**
 * Parses the summarizer reply into { summary, facts[] }.
 * Tolerant: accepts missing labels (whole text becomes the summary), bullets
 * written as "-", "*", "•" or numbered lines.
 */
export function parseSummaryReply(raw, { maxFacts = 12 } = {}) {
    const text = String(raw ?? '').replace(/\r/g, '').trim();
    if (!text) {
        return { summary: '', facts: [] };
    }

    const summaryMatch = /(?:^|\n)\s*SUMMARY\s*:?\s*([\s\S]*?)(?=\n\s*FACTS\s*:?\s*(?:\n|$)|$)/i.exec(text);
    const factsMatch = /(?:^|\n)\s*FACTS\s*:?\s*([\s\S]*)$/i.exec(text);

    const summary = (summaryMatch ? summaryMatch[1] : (factsMatch ? '' : text)).replace(/\s+/g, ' ').trim();
    const facts = [];
    if (factsMatch) {
        for (const rawLine of factsMatch[1].split('\n')) {
            const line = rawLine.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').trim();
            if (line && !/^(none|n\/a|no facts)\.?$/i.test(line)) {
                facts.push(line.slice(0, 200));
            }
            if (facts.length >= maxFacts) {
                break;
            }
        }
    }

    if (!summary && !facts.length) {
        return { summary: text.slice(0, 2000), facts: [] };
    }
    return { summary: summary.slice(0, 4000), facts };
}

/**
 * Compact block for the main prompt. Empty when there is nothing to remember.
 */
export function buildMemoryInjection({ summary = '', facts = [], maxChars = 1500 } = {}) {
    const cleanSummary = String(summary ?? '').replace(/\s+/g, ' ').trim();
    const cleanFacts = (Array.isArray(facts) ? facts : []).map(fact => String(fact ?? '').trim()).filter(Boolean);
    if (!cleanSummary && !cleanFacts.length) {
        return '';
    }

    const parts = ['[Story memory — earlier chat, summarized]'];
    if (cleanSummary) {
        parts.push(cleanSummary);
    }
    if (cleanFacts.length) {
        parts.push(`Remember: ${cleanFacts.join('; ')}.`);
    }

    let block = parts.join('\n');
    const limit = Math.max(200, Math.round(Number(maxChars) || 1500));
    if (block.length > limit) {
        block = `${block.slice(0, Math.max(1, limit - 1)).trimEnd()}…`;
    }
    return block;
}
