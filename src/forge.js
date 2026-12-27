/**
 * Pure logic for "Build inner self from card" — an AI pass that reads a
 * SillyTavern character card and writes a tailored inner-self setup
 * (Kind, Goal, character Notes) for that character.
 */

/** Reads the card fields safely, trimmed for the prompt. */
export function cardFields(character = {}) {
    const data = character?.data && typeof character.data === 'object' ? character.data : {};
    const pick = (value, limit) => String(value ?? '').replace(/\r/g, '').trim().slice(0, limit);
    return {
        name: pick(character?.name || data.name, 80),
        description: pick(character?.description || data.description, 1800),
        personality: pick(character?.personality || data.personality, 600),
        scenario: pick(character?.scenario || data.scenario, 500),
        firstMes: pick(character?.first_mes || data.first_mes, 400),
        examples: pick(character?.mes_example || data.mes_example, 400),
    };
}

/** The two prompts for the forge call. */
export function buildForgePrompt({ character = {}, userName = 'user' } = {}) {
    const card = cardFields(character);
    const system = [
        'You design the "inner self" for a SillyTavern roleplay character.',
        'The inner self is the same character turned inward: same voice and core personality, but more honest, uninhibited, blunt and forward — devoted to ' + (userName || 'the user') + ' and pushing the physical character toward them.',
        'Read the character card and write three fields tailored to THIS character:',
        'KIND: 2-3 sentences describing how this character\'s inner self behaves and speaks — mirroring their voice, what they push for, any quirks.',
        'GOAL: 1-2 sentences describing what this inner self wants for the character and ' + (userName || 'the user') + '.',
        'NOTES: 3-6 lines, each starting with "- ", listing concrete things a scene writer must remember about this character: habits, secrets, wants, boundaries, and relationship facts from the card.',
        'Write in English, plain text, third person. Do not invent facts that contradict the card.',
        'Reply with exactly these three labels and nothing else.',
    ].join('\n');

    const prompt = [
        `Character: ${card.name || 'Unnamed'}`,
        '',
        'Description:',
        card.description || '(none)',
        '',
        'Personality:',
        card.personality || '(none)',
        '',
        'Scenario:',
        card.scenario || '(none)',
        '',
        'First message:',
        card.firstMes || '(none)',
        '',
        'Example dialogue:',
        card.examples || '(none)',
    ].join('\n');

    return { system, prompt };
}

/**
 * Parses the forge reply into { kind, goal, notes[] }.
 * Tolerant of missing labels: bare text becomes the Kind.
 */
export function parseForgeReply(raw) {
    const text = String(raw ?? '').replace(/\r/g, '').trim();
    if (!text) {
        return { kind: '', goal: '', notes: [] };
    }

    const section = label => {
        const match = new RegExp(`(?:^|\\n)\\s*${label}\\s*:?\\s*([\\s\\S]*?)(?=\\n\\s*(?:KIND|GOAL|NOTES)\\s*:?\\s*(?:\\n|$)|$)`, 'i').exec(text);
        return match ? match[1].trim() : '';
    };

    const kind = section('KIND').replace(/\s+/g, ' ').trim();
    const goal = section('GOAL').replace(/\s+/g, ' ').trim();
    const notes = [];
    for (const rawLine of section('NOTES').split('\n')) {
        const line = rawLine.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').trim();
        if (line && !/^(none|n\/a)\.?$/i.test(line)) {
            notes.push(line.slice(0, 240));
        }
        if (notes.length >= 8) {
            break;
        }
    }

    if (!kind && !goal && !notes.length) {
        return { kind: text.slice(0, 1200), goal: '', notes: [] };
    }
    return { kind: kind.slice(0, 1200), goal: goal.slice(0, 800), notes };
}
