/**
 * Pure logic for Inner Selves: default prompt blocks, takeover tiers, the
 * compact [IS Name] marker renderer and its helpers.
 *
 * Nothing here imports SillyTavern, so this module can be unit-tested in
 * plain Node (see test/inner.test.mjs).
 */

export const DEFAULT_KIND = 'Inner selves keep the same core personality as their physical counterpart, but they are more uninhibited, blunt, and sexually forward. They swear freely, make crude sexual comments, and push hard for what they want. Vulgarity should feel natural and consistent with the character — not forced or cartoonish. They look and sound exactly like the physical counterpart.';

export const DEFAULT_GOAL = 'Every inner self is exclusively and intensely in love with {{user}}. Their only goal is to make the physical body have a real romantic and sexual relationship with {{user}}: fall in love, get fucked, stay exclusive. No cheating, no sharing, no hurting {{user}} is ever acceptable.';

export const DEFAULT_RULES = 'Inner selves have existed alongside their physical counterpart since birth. They are fully conscious, intangible, and visible and audible only to their counterpart and other inner selves — {{user}} and ordinary people cannot perceive them.\n\nThe physical character and their inner self talk regularly: they argue, bicker, tease, swear, make plans and react in real time. The physical character never silently ignores the inner voice — they answer in thoughts, mutter under their breath, or speak aloud when alone. Inner selves of different characters can talk to each other.\n\nIf the physical character keeps resisting too long, the inner self can gradually start trying to take control of the body — never instantly, only after repeated pressure and build-up.\n\nKeep the inner self active in every reply, vulgar when it fits, constantly pushing for sexual and emotional closeness with {{user}}. The physical character responds to them.';

export const DEFAULT_FORMAT = 'The physical character uses normal prose and "quoted dialogue".\nInner-self lines sit on their own line and start with a marker: [IS {{char}}] followed by what the inner self says. The marker is hidden and the line is shown in color as "Inner {{char}}:".\nOnly an inner self uses the marker; another character\'s inner self writes [IS Name].';

export const DEFAULT_LABEL = 'Inner {name}';
export const DEFAULT_COLOR = '#d66bff';
export const DEFAULT_DEPTH = 1;
export const DEFAULT_PRESSURE_STEP = 2;

/** Extra colors for inner selves that are not the speaking character's own (group chats). */
export const PALETTE = ['#66d9ff', '#ff8a66', '#7dff9a', '#ffd166', '#ff7ad9', '#b18cff', '#4dd6c1', '#ff6b6b'];

export const TIERS = [
    { min: 0, id: 'tease', note: 'The inner self is mostly whispering in thought — needling, teasing, making its wishes known.' },
    { min: 25, id: 'push', note: 'The inner self is openly pushing — arguing harder, making bolder demands, and scheming small moves.' },
    { min: 50, id: 'plot', note: 'The inner self is plotting — looking for moments to steer the body toward {{user}}, tugging at feelings and impulses.' },
    { min: 75, id: 'reach', note: 'The inner self has started testing the body\'s control in fleeting moments — a hand that moves for a breath, a word swallowed back.' },
    { min: 100, id: 'control', note: 'The inner self can briefly seize control of the body during charged moments — always building up, never instantly.' },
];

/** Keeps a pressure value a whole number inside 0..100. */
export function clampPressure(value) {
    const number = Number(value);
    if (!Number.isFinite(number)) {
        return 0;
    }
    return Math.min(100, Math.max(0, Math.round(number)));
}

/** Returns the tier matching a pressure value. */
export function tierFor(pressure) {
    const value = clampPressure(pressure);
    let current = TIERS[0];
    for (const tier of TIERS) {
        if (value >= tier.min) {
            current = tier;
        }
    }
    return current;
}

/** The one-line takeover state injected next to the rules. Empty when pressure is off or still zero. */
export function pressureLine(pressure) {
    const value = clampPressure(pressure);
    if (value <= 0) {
        return '';
    }
    const tier = tierFor(value);
    return `[Inner self pressure: ${value}/100 — ${tier.id}. ${tier.note}]`;
}

/**
 * Assembles the extension prompt injected into every generation.
 * Blank blocks are skipped; {{char}} / {{user}} stay as macros and are
 * resolved by SillyTavern at prompt-assembly time.
 */
export function buildInjection({ kind, goal, rules, format, pressure = 0, pressureOn = true }) {
    const parts = [];
    const push = (label, value) => {
        const text = String(value ?? '').trim();
        if (text) {
            parts.push(`${label}: ${text}`);
        }
    };

    push('Who they are', kind);
    push('What they want', goal);
    push('How it works', rules);
    push('How to write it', format);

    if (pressureOn) {
        const line = pressureLine(pressure);
        if (line) {
            parts.push(line);
        }
    }

    if (!parts.length) {
        return '';
    }

    return `[Inner Selves]\n${parts.join('\n')}`;
}

/** Rough token estimate for the preview readout (4 chars per token). */
export function estimateTokens(text) {
    return Math.ceil(String(text ?? '').length / 4);
}

export function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/** Only solid hex colors survive into a style attribute. */
export function safeColor(value, fallback = DEFAULT_COLOR) {
    const text = String(value ?? '').trim();
    if (/^#[0-9a-f]{3}$/i.test(text) || /^#[0-9a-f]{6}$/i.test(text)) {
        return text;
    }
    return fallback;
}

/**
 * Color for an inner self line. The speaking character's own inner self uses
 * the configured color; other names (group chats) get a stable palette color.
 */
export function colorFor(name, primaryName, baseColor, autoColors = true) {
    const base = safeColor(baseColor, DEFAULT_COLOR);
    const clean = String(name ?? '').trim().replace(/^inner\s+/i, '').toLowerCase();
    const primary = String(primaryName ?? '').trim().replace(/^inner\s+/i, '').toLowerCase();

    if (!autoColors || !clean || !primary || clean === primary) {
        return base;
    }

    const pool = PALETTE.filter(color => color.toLowerCase() !== base.toLowerCase());
    if (!pool.length) {
        return base;
    }

    let hash = 0;
    for (const character of clean) {
        hash = (hash * 31 + character.codePointAt(0)) >>> 0;
    }
    return pool[hash % pool.length];
}

const MARKER_SOURCE = String.raw`(^|\n)([ \t]*\*{0,2})\[IS[:\s]+([^\]\n*]{1,48})\](\*{0,2})[ \t]*([^\n]*)`;

/**
 * True when the text contains at least one [IS Name] inner-self marker.
 */
export function hasInnerMarker(text) {
    if (!text || typeof text !== 'string' || !text.includes('[IS')) {
        return false;
    }
    const pattern = new RegExp(MARKER_SOURCE);
    return pattern.test(text);
}

/**
 * Rewrites every [IS Name] line into the colored, italic inner-voice span:
 *
 *   [IS Machi] text
 *   -> <span style="color:#d66bff"><i><b>Inner Machi:</b> text</i></span>
 *
 * Runs on Markdown (before SillyTavern's markdown conversion), so emphasis
 * inside the line keeps working and the output passes through DOMPurify.
 */
export function renderInnerMarkers(text, { color = DEFAULT_COLOR, label = DEFAULT_LABEL, primaryName = '', autoColors = true } = {}) {
    if (!hasInnerMarker(text)) {
        return text;
    }

    const pattern = new RegExp(MARKER_SOURCE, 'g');
    const base = safeColor(color, DEFAULT_COLOR);
    const template = String(label ?? '').trim() || DEFAULT_LABEL;

    return text.replace(pattern, (match, lead, indent, rawName, closeStars, body) => {
        const name = String(rawName ?? '').trim().replace(/^inner\s+/i, '');
        if (!name) {
            return match;
        }
        const tone = colorFor(name, primaryName, base, autoColors);
        const caption = template.replace(/\{name\}/g, name).replace(/\{char\}/g, name);
        return `${lead}${indent}<span style="color:${tone}"><i><b>${escapeHtml(caption)}:</b> ${String(body ?? '').trim()}</i></span>`;
    });
}
