import { getContext, renderExtensionTemplateAsync } from '../../../extensions.js';
import { POPUP_RESULT, POPUP_TYPE, Popup } from '../../../popup.js';
import {
    DEFAULT_COLOR,
    DEFAULT_DEPTH,
    DEFAULT_FORMAT,
    DEFAULT_GOAL,
    DEFAULT_KIND,
    DEFAULT_LABEL,
    DEFAULT_PRESSURE_STEP,
    DEFAULT_RULES,
    buildInjection,
    clampPressure,
    colorFor,
    escapeHtml,
    estimateTokens,
    hasInnerMarker,
    pressureLine,
    renderInnerMarkers,
    safeColor,
    tierFor,
} from './src/inner.js';
import {
    ROOM_DEFAULTS,
    ROOM_SCENE_CAP,
    buildRoomMessages,
    buildRoomEffect,
    buildRoomSystem,
    buildWeaveSystem,
    buildWeaveTask,
    extractInnerBeats,
    hasInnerBeat,
    parseWeaveState,
    stripCodeFence,
    weaveKeepsOriginal,
    weavePreservesFormatting,
    buildRoomTranscript,
    clampRoomSettings,
    clampText,
    normalizeInnerMarkers,
    tidyMarkers,
    spliceBeats,
    extractModelText,
    parseRoomReply,
    roomTask,
    tailFromChat,
} from './src/room.js';
import {
    MEMORY_DEFAULTS,
    buildMemoryInjection,
    buildSummaryRequest,
    clampMemorySettings,
    needsSummary,
    parseSummaryReply,
    summaryLine,
} from './src/memory.js';
import { buildForgePrompt, parseForgeCard, parseForgeReply } from './src/forge.js';

const EXTENSION_FOLDER = 'third-party/st-inner-selves';
const MODULE = 'innerSelves';
const PROMPT_KEY = 'st-inner-selves';
const MEMORY_KEY = 'st-inner-selves-memory';
const ROOM_EFFECT_KEY = 'st-inner-selves-room-effect';
const MENU_ICON = 'fa-brain';
const MENU_LABEL = 'Inner Selves';

/** Position constants from SillyTavern's extension_prompt_types / extension_prompt_roles. */
const IN_CHAT = 1;
const ROLE_SYSTEM = 0;

const DEFAULTS = Object.freeze({
    enabled: true,
    injectMainChat: false,
    autoForge: true,
    kind: DEFAULT_KIND,
    goal: DEFAULT_GOAL,
    rules: DEFAULT_RULES,
    format: DEFAULT_FORMAT,
    color: DEFAULT_COLOR,
    label: DEFAULT_LABEL,
    autoColors: true,
    depth: DEFAULT_DEPTH,
    pressure: true,
    pressureStep: DEFAULT_PRESSURE_STEP,
    ...ROOM_DEFAULTS,
    ...MEMORY_DEFAULTS,
    characterOverrides: {},
    roomPos: null,
});

/* ------------------------------------------------------------------ settings */

function getSettings() {
    const context = getContext();
    const store = context.extensionSettings;
    if (!store[MODULE] || typeof store[MODULE] !== 'object' || Array.isArray(store[MODULE])) {
        store[MODULE] = {};
    }
    const settings = store[MODULE];

    for (const [key, value] of Object.entries(DEFAULTS)) {
        if (settings[key] === undefined || typeof settings[key] !== typeof value) {
            settings[key] = value;
        }
    }

    settings.enabled = Boolean(settings.enabled);
    settings.injectMainChat = Boolean(settings.injectMainChat);
    settings.autoForge = Boolean(settings.autoForge);
    settings.pressure = Boolean(settings.pressure);
    settings.autoColors = Boolean(settings.autoColors);
    settings.color = safeColor(settings.color, DEFAULT_COLOR);
    settings.label = String(settings.label || DEFAULT_LABEL);
    settings.depth = Math.min(20, Math.max(0, Math.round(Number(settings.depth) || 0)));
    settings.pressureStep = Math.min(10, Math.max(1, Math.round(Number(settings.pressureStep) || DEFAULT_PRESSURE_STEP)));
    Object.assign(settings, clampRoomSettings(settings));
    Object.assign(settings, clampMemorySettings(settings));
    if (!settings.characterOverrides || typeof settings.characterOverrides !== 'object' || Array.isArray(settings.characterOverrides)) {
        settings.characterOverrides = {};
    }
    if (settings.roomPos !== null && settings.roomPos !== undefined
        && (typeof settings.roomPos !== 'object' || !Number.isFinite(Number(settings.roomPos.left)) || !Number.isFinite(Number(settings.roomPos.top)))) {
        settings.roomPos = null;
    }
    return settings;
}

/* ---------------------------------------------------- per-character overrides */

function activeAvatar() {
    const context = getContext();
    return context.characters?.[context.characterId]?.avatar || '';
}

function getOverride(settings, avatar = activeAvatar()) {
    const override = avatar ? settings.characterOverrides?.[avatar] : null;
    return override && typeof override === 'object' && override.enabled !== false ? override : null;
}

/**
 * Kind / Goal / notes for the character in the open chat: the AI-built
 * per-character override when one exists, otherwise the global fields.
 */
function effectivePrompt(settings) {
    const override = getOverride(settings);
    const card = override && override.card && typeof override.card === 'object' ? override.card : null;
    if (override && (override.kind || override.goal)) {
        return { kind: override.kind || settings.kind, goal: override.goal || settings.goal, notes: override.notes || '', card, innerName: card?.name || '' };
    }
    return { kind: settings.kind, goal: settings.goal, notes: '', card, innerName: card?.name || '' };
}

/** The per-chat inner-card state (used when the character has no saved override yet). */
function getInnerCard(settings) {
    const prompt = effectivePrompt(settings);
    if (prompt.card) {
        return prompt.card;
    }
    const state = getChatState(false);
    return state && state.innerCard && typeof state.innerCard === 'object' ? state.innerCard : null;
}

/** Saves the current inner card: onto the character override when one exists, otherwise onto the chat state. */
function saveInnerCard(cardPatch) {
    if (!cardPatch || typeof cardPatch !== 'object') {
        return;
    }
    const settings = getSettings();
    const context = getContext();
    const avatar = activeAvatar();
    const override = avatar ? settings.characterOverrides?.[avatar] : null;
    const merge = base => ({
        name: String(cardPatch.name || base?.name || '').slice(0, 24),
        mood: String(cardPatch.mood || base?.mood || 'curious').slice(0, 32),
        look: String(cardPatch.look || base?.look || '').slice(0, 200),
        outfit: String(cardPatch.outfit || base?.outfit || '').slice(0, 160),
        stats: {
            desire: cardPatch.stats?.desire ?? base?.stats?.desire ?? 50,
            restraint: cardPatch.stats?.restraint ?? base?.stats?.restraint ?? 50,
            takeover: cardPatch.stats?.takeover ?? base?.stats?.takeover ?? 0,
        },
    });
    if (override && typeof override === 'object') {
        override.card = merge(override.card);
        context.saveSettingsDebounced();
    } else {
        const state = getChatState(true);
        if (state) {
            state.innerCard = merge(state.innerCard);
            context.saveMetadataDebounced();
        }
    }
}

function patchSettings(patch) {
    Object.assign(getSettings(), patch);
    getContext().saveSettingsDebounced();
    refreshInjection();
    renderReadout();
}

/* ------------------------------------------------------------ chat pressure */

function getChatState(create = false) {
    const context = getContext();
    const metadata = context.chatMetadata;
    if (!metadata || typeof metadata !== 'object') {
        return null;
    }

    let state = metadata[MODULE];
    if (!state || typeof state !== 'object' || Array.isArray(state)) {
        if (!create) {
            return { pressure: 0 };
        }
        metadata[MODULE] = state = {};
    }

    state.pressure = clampPressure(state.pressure);
    return state;
}

function setPressure(value) {
    const context = getContext();
    const metadata = context.chatMetadata;
    if (!metadata || typeof metadata !== 'object') {
        return;
    }
    const state = getChatState(true);
    if (!state) {
        return;
    }
    state.pressure = clampPressure(value);
    context.saveMetadataDebounced();
    refreshInjection();
    renderReadout();
}

/* ----------------------------------------------------------------- injection */

function refreshInjection() {
    const context = getContext();
    const settings = getSettings();

    try {
        if (!settings.enabled) {
            context.setExtensionPrompt(PROMPT_KEY, '', IN_CHAT, 0, false);
            context.setExtensionPrompt(MEMORY_KEY, '', IN_CHAT, 0, false);
            context.setExtensionPrompt(ROOM_EFFECT_KEY, '', IN_CHAT, 0, false);
            return;
        }

        // Classic mode: inner-self rules in the main prompt. Off by default — inner selves live in the Inner Room.
        if (settings.injectMainChat) {
            const state = getChatState(false);
            const prompt = effectivePrompt(settings);
            const text = buildInjection({
                kind: prompt.kind,
                goal: prompt.goal,
                rules: settings.rules,
                format: settings.format,
                pressure: state ? state.pressure : 0,
                pressureOn: settings.pressure,
            });
            context.setExtensionPrompt(PROMPT_KEY, text, IN_CHAT, settings.depth, false, ROLE_SYSTEM);
        } else {
            context.setExtensionPrompt(PROMPT_KEY, '', IN_CHAT, 0, false);
        }

        // Rolling memory block: summarized older chat + facts for the main prompt.
        const state = getChatState(false);
        const memory = state && state.memory && typeof state.memory === 'object' ? state.memory : null;
        if (settings.memoryInject && memory) {
            const block = buildMemoryInjection({
                summary: memory.text || '',
                facts: memory.facts || [],
                maxChars: Math.max(500, settings.memoryMaxTokens * 5),
            });
            context.setExtensionPrompt(MEMORY_KEY, block, IN_CHAT, 2, false, ROLE_SYSTEM);
        } else {
            context.setExtensionPrompt(MEMORY_KEY, '', IN_CHAT, 0, false);
        }

        // Latest room scene digest: the main chat feels what the inner self just did.
        const effect = settings.roomEffect && state && state.roomEffect && typeof state.roomEffect === 'object'
            ? String(state.roomEffect.text || '')
            : '';
        context.setExtensionPrompt(ROOM_EFFECT_KEY, effect, IN_CHAT, 1, false, ROLE_SYSTEM);
    } catch (error) {
        console.error('[Inner Selves] Could not update the prompt injection', error);
    }
}

/* -------------------------------------------------------------- message hook */

/* ------------------------------------------------------------ inner beat HTML */

function beatTone(name, charName, settings) {
    return colorFor(name, charName, settings.color, settings.autoColors);
}

function buildBeatHtml(rows, settings, charName) {
    const primary = rows[0]?.name || '';
    const accent = beatTone(primary, charName, settings);
    const hex = /^#[0-9a-f]{6}$/i.test(accent);
    const border = hex ? `${accent}73` : accent;
    const tint = hex ? `${accent}24` : 'rgba(143,75,255,0.14)';
    const headerName = primary || escapeHtml(settings.label || 'Inner self');
    const lines = rows.map(row => {
        const tone = beatTone(row.name, charName, settings);
        const label = String(settings.label || 'Inner {name}').replace(/\{name\}/g, row.name).replace(/\{char\}/g, row.name);
        const escaped = escapeHtml(row.text);
        const formatted = escaped
            .split(/(["“][^"”\n]{1,600}["”])/g)
            .map(segment => (/^["“]/.test(segment)
                ? `<span class="note-is-beat-say" style="color:var(--SmartThemeQuoteColor, #ffcf7a);font-style:normal;">${segment}</span>`
                : `<i style="color:${tone}">${segment.replace(/\n/g, '<br>')}</i>`))
            .join('');
        return `<div class="note-is-beat-line" style="margin:2px 0;"><span style="color:${tone}"><b>${escapeHtml(label)}:</b></span> ${formatted}</div>`;
    }).join('');
    return `<div class="note-is-beat" style="margin:10px 0;padding:9px 12px 9px 14px;border-radius:12px;border:1px solid ${border};border-left:3px solid ${accent};background:linear-gradient(135deg, ${tint}, rgba(0,0,0,0.14));"><div class="note-is-beat-head" style="font-size:0.68em;letter-spacing:0.14em;text-transform:uppercase;opacity:0.62;margin-bottom:3px;">✦ ${escapeHtml(headerName)}</div>${lines}</div>`;
}

/**
 * Renders woven inner-self lines as compact animated bubbles between the reply's prose lines.
 * Tolerates markdown wrappers around the marker (*, _, **, >, backticks), a colon after it,
 * and markers that appear mid-line. Uses the inner-self card name for the label.
 */
function renderWovenHtml(mes, settings, charName) {
    const innerName = String(charName || '').trim();
    const lines = tidyMarkers(String(mes ?? '').replace(/\r/g, '')).split('\n');
    const out = [];
    let beat = [];
    const flush = () => {
        if (!beat.length) {
            return;
        }
        out.push('', buildBeatHtml(beat, settings, charName), '');
        beat = [];
    };
    for (const rawLine of lines) {
        const trimmed = rawLine.trim();
        const unwrapped = trimmed.replace(/^[\s>*_`]+/, '');
        const lead = /^\[IS[:\s\-–—]*([^\]]*?)\]\s*[*_`]*\s*[:\-–—]?\s*(.*)$/i.exec(unwrapped);
        if (lead) {
            beat.push({ name: innerName, text: lead[2].replace(/[*_`\s]+$/, '').trim() });
            continue;
        }
        const inline = /^(.*?\S)\s*\[IS[:\s\-–—]*([^\]]*?)\]\s*[*_`]*\s*[:\-–—]?\s*(.*)$/i.exec(trimmed);
        if (inline) {
            flush();
            out.push(inline[1].trim());
            beat.push({ name: innerName, text: inline[3].replace(/[*_`\s]+$/, '').trim() });
            continue;
        }
        // Stray/truncated marker (model broke the bracket): never show raw "[IS ..." text.
        if (/^[*_`>\s]*\[IS\b/i.test(trimmed)) {
            const rest = trimmed.replace(/^[*_`>\s]*\[IS\b[^\]]*\]?\s*/i, '').trim();
            if (rest) {
                beat.push({ name: innerName, text: rest.replace(/[*_`\s]+$/, '').trim() });
            }
            continue;
        }
        flush();
        out.push(rawLine);
    }
    flush();
    return out.join('\n');
}

function installFormatterHook() {
    const context = getContext();
    const addHook = context.messageFormatter?.addHook;

    if (typeof addHook !== 'function') {
        console.warn('[Inner Selves] This SillyTavern build has no message formatter hooks; inner-self lines will show their raw [IS Name] marker. Update SillyTavern to 1.19 or newer.');
        return false;
    }

    context.messageFormatter.addHook((mes, info) => {
        if (!info || info.isUser || info.isSystem || info.isReasoning) {
            return mes;
        }
        const settings = getSettings();
        if (!settings.enabled) {
            return mes;
        }
        const text = String(mes ?? '');
        if (!text.includes('[IS')) {
            return mes;
        }
        const messageChar = String(info.characterName || info.ch_name || '').trim();
        return renderWovenHtml(text, settings, messageChar);
    }, { stage: 'afterRegex', order: 50 });

    return true;
}

function onMessageReceived(messageId, type = 'normal') {
    const context = getContext();
    const settings = getSettings();
    if (!settings.enabled) {
        return;
    }

    const chat = context.chat || [];
    const message = chat[messageId];
    if (!message || message.is_user || message.is_system || typeof message.mes !== 'string') {
        return;
    }

    // Classic mode counts inner-self markers in the main reply; otherwise the room drives pressure.
    if (settings.injectMainChat && settings.pressure && hasInnerMarker(message.mes)) {
        const state = getChatState(true);
        if (state) {
            const next = clampPressure(state.pressure + settings.pressureStep);
            if (next !== state.pressure) {
                state.pressure = next;
                context.saveMetadataDebounced();
                refreshInjection();
                renderReadout();
            }
        }
    }

    // Automatic Inner Room scene only for a fresh character reply that answers the user
    // (not for greetings on chat load, and not for swipes — those are handled separately).
    const isFreshReply = messageId === chat.length - 1
        && messageId > 0
        && Boolean(chat[messageId - 1]?.is_user)
        && type !== 'first_message'
        && type !== 'swipe';
    if (settings.roomAuto && isFreshReply) {
        scheduleRoomScene(messageId, false);
    }
}

/* ---------------------------------------------------------------- inner room */

let roomBusy = false;
let roomQueue = Promise.resolve();

function roomNames() {
    const context = getContext();
    const character = context.characters?.[context.characterId];
    const charName = String(context.name2 || character?.name || '').trim();
    const userName = String(context.name1 || '').trim() || 'You';
    return { context, charName, userName };
}

function latestAssistantIndex() {
    const chat = getContext().chat || [];
    for (let index = chat.length - 1; index >= 0; index -= 1) {
        const message = chat[index];
        if (message && !message.is_user && !message.is_system && typeof message.mes === 'string' && message.mes.trim()) {
            return index;
        }
    }
    return -1;
}

function getRoomScenes(create = false) {
    const state = getChatState(create);
    if (!state) {
        return [];
    }
    if (!Array.isArray(state.room)) {
        if (!create) {
            return [];
        }
        state.room = [];
    }
    // 1.1 stored free-form chat turns ({role,text}); scenes are {after,text,at}. Drop the old shape.
    if (state.room.some(item => item && typeof item === 'object' && 'role' in item)) {
        if (!create) {
            return [];
        }
        state.room = [];
    }
    return state.room;
}

/**
 * Generic text call for inner-work: chosen Connection Manager profile first, main connection as fallback.
 * maxTokens = null means "no cap" — the provider default is used (profile requests omit max_tokens entirely).
 */
async function callTextModel({ settings, messages, system, prompt, maxTokens = null }) {
    const context = getContext();
    const profiles = context.extensionSettings?.connectionManager?.profiles ?? [];
    const profile = settings.roomProfile ? profiles.find(item => item.id === settings.roomProfile) : null;
    const capped = Number.isFinite(Number(maxTokens)) && Number(maxTokens) > 0 ? Math.round(Number(maxTokens)) : null;
    // "No cap" still sends a generous numeric max_tokens: several providers (Anthropic direct, Gemini, some gateways)
    // require the field, and reasoning models need head-room for thoughts plus the answer.
    const capPlan = capped ? [capped, Math.min(2000, Math.max(capped * 2, capped + 200))] : [4096, 8192];
    const isCapError = message => /max[_ ]?tokens|max output|max_output|maximum.*token|too large|too many|at least|minimum|too small/i.test(message);

    if (profile) {
        let shared = null;
        try {
            shared = await import('../../shared.js');
        } catch (error) {
            console.error('[Inner Selves] Connection Manager module unavailable', error);
        }
        if (shared) {
            const service = shared.ConnectionManagerRequestService;
            const selectedType = String(context.CONNECT_API_MAP?.[profile.api]?.selected || '');
            const textMode = selectedType === 'textgenerationwebui';
            const combined = `${system}\n\n${prompt}`;
            const plans = textMode
                ? [{ payload: combined, custom: { includePreset: true, includeInstruct: true } }]
                : [
                    { payload: messages, custom: { includePreset: false, includeInstruct: false } },
                    { payload: messages, custom: { includePreset: true, includeInstruct: true } },
                ];
            for (const plan of plans) {
                const tried = new Set();
                for (const cap of capPlan) {
                    const marker = `${cap}`;
                    if (tried.has(marker)) {
                        continue;
                    }
                    try {
                        const result = await service.sendRequest(profile.id, plan.payload, cap, {
                            stream: false,
                            extractData: true,
                            signal: null,
                            ...plan.custom,
                        });
                        const text = extractModelText(result);
                        if (text) {
                            return text;
                        }
                        // Some reasoning models put everything in a reasoning field when cut short; retry bigger first.
                        const reasoning = String(result?.reasoning_content || result?.reasoning || result?.message?.reasoning_content || '').trim();
                        if (reasoning && cap >= Math.max(...capPlan)) {
                            console.warn(`[Inner Selves] Profile "${profile.name || profile.id}" returned only reasoning text — using it as the answer.`);
                            return reasoning;
                        }
                        console.warn(`[Inner Selves] Empty reply from profile "${profile.name || profile.id}" at ${cap} tokens${reasoning ? ' (reasoning only)' : ''} — retrying larger.`);
                    } catch (error) {
                        const message = String(error?.message || error);
                        console.warn(`[Inner Selves] Profile "${profile.name || profile.id}" (${plan.custom.includePreset ? 'preset' : 'no preset'}, ${cap} tokens) failed:`, message);
                        if (isCapError(message)) {
                            // Retry once with a different cap (larger for "too small", smaller for "too large").
                            const alt = /too large|too many|maximum/i.test(message)
                                ? Math.min(2048, Math.max(512, Math.floor(cap / 2)))
                                : Math.min(16384, cap * 2);
                            if (!tried.has(`${alt}`)) {
                                try {
                                    const retry = await service.sendRequest(profile.id, plan.payload, alt, {
                                        stream: false,
                                        extractData: true,
                                        signal: null,
                                        ...plan.custom,
                                    });
                                    const retryText = extractModelText(retry);
                                    if (retryText) {
                                        return retryText;
                                    }
                                } catch (retryError) {
                                    console.warn('[Inner Selves] Cap-adjusted retry failed:', String(retryError?.message || retryError));
                                }
                            }
                        }
                        tried.add(marker);
                        break;
                    }
                }
            }
            toastr.warning('Room connection profile failed — using the main chat connection this time.', 'Inner Selves');
        }
    }

    for (const cap of capPlan) {
        const raw = await context.generateRaw({ systemPrompt: system, prompt, responseLength: cap });
        const text = extractModelText(raw);
        if (text) {
            return text;
        }
    }
    return '';
}

/* ------------------------------------------------------------ weave indicator */

/** Shows an animated "weaving" line on the message while the second pass runs. */
function showWeaveIndicator(messageId) {
    try {
        const host = document.querySelector(`.mes[mesid="${messageId}"] .mes_text`);
        if (!host) {
            return;
        }
        hideWeaveIndicator(messageId);
        const badge = document.createElement('div');
        badge.className = 'note-is-weaving';
        badge.id = `is-weaving-${messageId}`;
        badge.innerHTML = '<span class="note-is-weaving-text">Weaving inner self</span><span class="note-is-weaving-dots"><i></i><i></i><i></i></span>';
        host.append(badge);
    } catch (error) {
        /* message not in DOM yet */
    }
}

function hideWeaveIndicator(messageId) {
    try {
        document.querySelectorAll(`.note-is-weaving${messageId !== undefined ? `#is-weaving-${messageId}` : ''}`).forEach(node => node.remove());
    } catch (error) { /* ignore */ }
}

async function generateRoomScene({ messageId = null, manual = false } = {}) {
    const settings = getSettings();
    if (!settings.enabled) {
        return;
    }
    const { context, charName, userName } = roomNames();
    if (!charName) {
        return;
    }
    const chat = context.chat || [];
    const target = Number.isInteger(messageId) && chat[messageId] && !chat[messageId].is_user && !chat[messageId].is_system
        ? messageId
        : latestAssistantIndex();
    if (target < 0) {
        return;
    }
    const message = chat[target];
    if (!message || typeof message.mes !== 'string') {
        return;
    }
    const state = getChatState(true);
    if (!state) {
        return;
    }

    if (!state.originals || typeof state.originals !== 'object') {
        state.originals = {};
    }
    const swipeId = Number.isInteger(message.swipe_id) ? message.swipe_id : 0;
    const key = `${target}:${swipeId}`;
    if (typeof state.originals[key] !== 'string') {
        state.originals[key] = message.mes;
    }
    const original = state.originals[key];

    const memory = state.memory && typeof state.memory === 'object' ? state.memory : null;
    const prompt = effectivePrompt(settings);
    const system = buildWeaveSystem({
        charName,
        userName,
        kind: prompt.kind,
        goal: prompt.goal,
        characterNotes: prompt.notes,
        pressureLine: settings.pressure ? pressureLine(state.pressure) : '',
        summary: memory?.text || '',
        facts: memory?.facts || [],
        innerCard: getInnerCard(settings),
    });
    const innerName = charName;
    const tail = tailFromChat(chat.slice(0, target), { charName, userName }, settings.roomTail);

    const buildRequest = taskText => {
        const request = buildRoomMessages({ system, tail, scenes: [], historyLimit: 0, budgetTokens: settings.roomBudget, task: taskText });
        const { transcript } = buildRoomTranscript({ tail, scenes: [], historyLimit: 0, budgetTokens: settings.roomBudget, task: taskText });
        return { request, transcript };
    };

    showWeaveIndicator(target);

    const maxTokens = Number(settings.roomMaxTokens) > 0 ? Number(settings.roomMaxTokens) : null;
    let merged = '';
    let nextCard = null;
    let fallbackBeats = '';
    let fallbackState = null;
    try {
        for (const strict of [false, true]) {
            const task = buildWeaveTask({ mainReply: original, charName, userName, innerName })
                + (strict ? `\n\nIMPORTANT: copy every original line exactly, word for word, in order. Do not change emphasis or line breaks. Only add new lines between them, include at least one [IS ${innerName || 'Inner ' + charName}] line, and end with the [IS-STATE] line.` : '');
            const { request, transcript } = buildRequest(task);
            const raw = await callTextModel({ settings, messages: request.messages, system, prompt: transcript, maxTokens });
            const parsed = parseWeaveState(stripCodeFence(raw).trim());
            const candidate = parsed.text;
            if (candidate && weavePreservesFormatting(candidate, original) && hasInnerBeat(candidate)) {
                merged = innerName ? normalizeInnerMarkers(candidate, innerName) : candidate;
                nextCard = parsed.state;
                break;
            }
            // Remember the model's beats so a rewritten reply can still be salvaged without touching the original text.
            if (hasInnerBeat(candidate)) {
                const beats = extractInnerBeats(candidate.replace(/^[^\[]*?\n(?=\[IS)/m, ''));
                if (beats) {
                    fallbackBeats = extractInnerBeats(candidate);
                    fallbackState = parsed.state || fallbackState;
                }
            }
            console.warn('[Inner Selves] Weave did not keep the reply intact (has inner beat: ' + hasInnerBeat(candidate) + ')' + (strict ? ' — salvaging beats around the original.' : ' — retrying stricter.'));
        }
        if (!merged && fallbackBeats) {
            const salvaged = spliceBeats(original, fallbackBeats);
            if (weaveKeepsOriginal(salvaged, original) && hasInnerBeat(salvaged)) {
                merged = innerName ? normalizeInnerMarkers(salvaged, innerName) : salvaged;
                nextCard = fallbackState;
                console.warn('[Inner Selves] Weave salvaged: inner beats inserted into the untouched original.');
                toastr.info('Inner self woven in around your reply — the original text was kept exact.', 'Inner Selves');
            }
        }
    } catch (error) {
        hideWeaveIndicator(target);
        console.error('[Inner Selves] Weave failed', error);
        if (manual) {
            toastr.error(String(error?.message || error), 'Inner Selves');
        }
        return;
    }

    hideWeaveIndicator(target);
    if (!merged) {
        if (message.mes !== original) {
            message.mes = original;
            if (Array.isArray(message.swipes) && message.swipes[swipeId] !== undefined) {
                message.swipes[swipeId] = original;
            }
            try { context.updateMessageBlock(target, message); } catch (error) { /* not rendered */ }
        }
        if (manual) {
            toastr.warning('Weave kept rewriting the reply — left the original untouched.', 'Inner Selves');
        }
        return;
    }

    message.mes = merged;
    if (Array.isArray(message.swipes) && message.swipe_id === swipeId && message.swipes[swipeId] !== undefined) {
        message.swipes[swipeId] = merged;
    }

    const scenes = getRoomScenes(true);
    const beats = extractInnerBeats(merged) || merged;
    const existing = scenes.findIndex(scene => Number(scene.after) === target);
    const scene = { after: target, text: beats, at: Date.now() };
    if (existing >= 0) {
        scenes[existing] = scene;
    } else {
        scenes.push(scene);
    }
    scenes.sort((left, right) => Number(left.after) - Number(right.after));
    while (scenes.length > ROOM_SCENE_CAP) {
        scenes.shift();
    }

    if (settings.pressure && !settings.injectMainChat) {
        state.pressure = clampPressure(state.pressure + settings.pressureStep);
    }
    if (nextCard) {
        saveInnerCard(nextCard);
    }
    delete state.roomEffect;
    context.saveMetadataDebounced();
    try {
        if (typeof context.saveChat === 'function') {
            await context.saveChat();
        } else if (typeof context.saveChatConditional === 'function') {
            await context.saveChatConditional();
        }
    } catch (error) {
        console.warn('[Inner Selves] Could not save chat after weave', error);
    }
    try {
        context.updateMessageBlock?.(target, message);
    } catch (error) { /* not rendered yet */ }
    refreshInjection();

    const inTokens = buildRequest(buildWeaveTask({ mainReply: original, charName, userName, innerName })).request.tokens;
    console.debug(`[Inner Selves] Woven into message ${target + 1} · ~${inTokens} tokens in`);

    await maybeSummarize({ manual: false });
}

/* ------------------------------------------------------------- chat memory */

function updateMemoryReadout() {
    const readout = document.querySelector('#is-memory-readout');
    if (!readout) {
        return;
    }
    const state = getChatState(false);
    const memory = state && state.memory && typeof state.memory === 'object' ? state.memory : null;
    const chat = (getContext().chat || []).filter(message => message && !message.is_system && typeof message.mes === 'string' && message.mes.trim());
    readout.textContent = memory && memory.upto
        ? `${memory.upto}/${chat.length} msgs summarized`
        : 'not summarized yet';
}

async function maybeSummarize({ manual = false } = {}) {
    const settings = getSettings();
    if (!settings.memoryEnabled && !manual) {
        return;
    }
    const context = getContext();
    const usable = [];
    (context.chat || []).forEach((message, index) => {
        if (message && !message.is_system && typeof message.mes === 'string' && message.mes.trim()) {
            usable.push({ message, index });
        }
    });
    const state = getChatState(true);
    if (!state) {
        return;
    }
    const memory = state.memory && typeof state.memory === 'object' ? state.memory : {};
    const upto = Math.max(0, Math.round(Number(memory.upto) || 0));
    let range = needsSummary({ total: usable.length, upto, keepRecent: settings.memoryKeepRecent, every: settings.memoryEvery });
    if (!range && manual) {
        const eligible = Math.max(0, usable.length - settings.memoryKeepRecent);
        if (eligible - upto >= 2) {
            range = { from: upto, to: eligible };
        }
    }
    if (!range) {
        if (manual) {
            toastr.info('Nothing new to summarize yet.', 'Inner Selves');
        }
        return;
    }

    const { charName, userName } = roomNames();
    const lines = usable.slice(range.from, range.to).map(({ message }) => summaryLine(message, { charName, userName, maxChars: 600 }));
    const { system, prompt } = buildSummaryRequest({
        prevSummary: memory.text || '',
        prevFacts: memory.facts || [],
        lines,
        maxTokens: settings.memoryMaxTokens,
        charName: charName || 'the character',
        userName: userName || 'the user',
    });

    try {
        const raw = await callTextModel({
            settings,
            messages: [{ role: 'system', content: system }, { role: 'user', content: prompt }],
            system,
            prompt,
            maxTokens: Math.max(220, settings.memoryMaxTokens + 100),
        });
        const parsed = parseSummaryReply(raw);
        if (!parsed.summary && !parsed.facts.length) {
            return;
        }
        state.memory = {
            text: parsed.summary,
            facts: parsed.facts.slice(0, 12),
            upto: range.to,
            updatedAt: Date.now(),
        };
        context.saveMetadataDebounced();
        refreshInjection();
        updateMemoryReadout();
        if (manual) {
            toastr.success(`Memory updated — ${range.to - range.from} messages folded in.`, 'Inner Selves');
        }
    } catch (error) {
        console.error('[Inner Selves] Summary failed', error);
        if (manual) {
            toastr.error(String(error?.message || error), 'Inner Selves');
        }
    }
}

/** Puts every woven reply back to its original text (used by the room's Clear button). */
function restoreOriginals() {
    const context = getContext();
    const state = getChatState(false);
    const chat = context.chat || [];
    const originals = state && state.originals && typeof state.originals === 'object' ? state.originals : {};
    for (const [key, original] of Object.entries(originals)) {
        const [indexPart, swipePart] = key.split(':');
        const index = Number(indexPart);
        const swipeId = Number(swipePart) || 0;
        const message = chat[index];
        if (!message || typeof original !== 'string') {
            continue;
        }
        if (Number.isInteger(message.swipe_id) && message.swipe_id === swipeId) {
            message.mes = original;
            if (Array.isArray(message.swipes) && message.swipes[swipeId] !== undefined) {
                message.swipes[swipeId] = original;
            }
            try { context.updateMessageBlock?.(index, message); } catch (error) { /* not rendered */ }
        }
    }
    if (state) {
        delete state.originals;
        delete state.merged;
    }
    try {
        if (typeof context.saveChat === 'function') {
            context.saveChat();
        }
    } catch (error) { /* ignore */ }
}

function scheduleRoomScene(messageId = null, manual = false) {
    roomQueue = roomQueue
        .then(async () => {
            roomBusy = true;
            try {
                await generateRoomScene({ messageId, manual });
            } finally {
                roomBusy = false;
            }
        })
        .catch(error => console.error('[Inner Selves] Room queue error', error));
    return roomQueue;
}

/* ------------------------------------------------------ from-card auto forge */

const forgeTried = new Set();

async function autoForgeIfNeeded() {
    const settings = getSettings();
    if (!settings.enabled || !settings.autoForge) {
        return;
    }
    const context = getContext();
    const character = context.characters?.[context.characterId];
    const avatar = activeAvatar();
    if (!character || !avatar || getOverride(settings)) {
        return;
    }
    if (forgeTried.has(avatar)) {
        return;
    }
    const chat = (context.chat || []).filter(message => message && !message.is_system && typeof message.mes === 'string' && message.mes.trim());
    // Only on the first exchange: greeting + the first user message.
    if (chat.length > 2) {
        return;
    }
    forgeTried.add(avatar);
    try {
        const { system, prompt } = buildForgePrompt({ character, userName: context.name1 || 'you' });
        const raw = await callTextModel({
            settings,
            messages: [{ role: 'system', content: system }, { role: 'user', content: prompt }],
            system,
            prompt,
            maxTokens: null,
        });
        const result = parseForgeReply(raw);
        if (!result.kind && !result.goal && !result.notes.length) {
            return;
        }
        const card = parseForgeCard(raw, { charName: character.name || '' });
        settings.characterOverrides[avatar] = {
            enabled: true,
            kind: result.kind || settings.kind,
            goal: result.goal || settings.goal,
            notes: result.notes.join('\n'),
            card,
            auto: true,
            at: Date.now(),
        };
        context.saveSettingsDebounced();
        refreshInjection();
        toastr.success(`Inner self built from ${character.name}'s card.`, 'Inner Selves');
    } catch (error) {
        console.error('[Inner Selves] Auto build from card failed', error);
    }
}

/* -------------------------------------------------------------- settings drawer */

function renderReadout() {
    const readout = document.querySelector('#is-pressure-readout');
    if (!readout) {
        return;
    }
    const settings = getSettings();
    const state = getChatState(false);
    const pressure = state ? state.pressure : 0;
    readout.textContent = settings.pressure ? `${pressure}/100 · ${tierFor(pressure).id}` : 'off';
    readout.classList.toggle('is-off', !settings.pressure);
}

function bindSettingsPanel() {
    const settings = getSettings();

    const enabled = document.querySelector('#is-enabled');
    if (enabled) {
        enabled.checked = settings.enabled;
        enabled.addEventListener('change', () => patchSettings({ enabled: enabled.checked }));
    }

    const pressure = document.querySelector('#is-pressure');
    if (pressure) {
        pressure.checked = settings.pressure;
        pressure.addEventListener('change', () => patchSettings({ pressure: pressure.checked }));
    }

    document.querySelector('#is-edit')?.addEventListener('click', () => openEditor());

    const bindToggle = (selector, key) => {
        const input = document.querySelector(selector);
        if (!input) {
            return;
        }
        input.checked = Boolean(settings[key]);
        input.addEventListener('change', () => patchSettings({ [key]: input.checked }));
    };
    bindToggle('#is-inject-main', 'injectMainChat');
    bindToggle('#is-room-auto', 'roomAuto');
    bindToggle('#is-room-weave', 'roomWeave');
    bindToggle('#is-auto-forge', 'autoForge');
    bindToggle('#is-memory-enabled', 'memoryEnabled');

    document.querySelector('#is-summarize-now')?.addEventListener('click', () => {
        if (roomBusy) {
            toastr.info('The room is busy — try again in a moment.', 'Inner Selves');
            return;
        }
        roomQueue = roomQueue.then(() => maybeSummarize({ manual: true })).catch(error => console.error('[Inner Selves] Summary error', error));
    });

    document.querySelector('#is-reset-pressure')?.addEventListener('click', () => {
        setPressure(0);
        toastr.info('Inner-self pressure reset for this chat.', 'Inner Selves');
    });

    renderReadout();
    updateMemoryReadout();
}

async function renderSettingsPanel() {
    const html = await renderExtensionTemplateAsync(EXTENSION_FOLDER, 'settings');
    const host = document.querySelector('#extensions_settings');
    if (!host) {
        console.warn('[Inner Selves] #extensions_settings not found; settings panel not added.');
        return;
    }
    host.insertAdjacentHTML('beforeend', html);
    bindSettingsPanel();
}

/* --------------------------------------------------------------- wand menu */

function addWandMenuItem() {
    const menu = document.getElementById('extensionsMenu');
    if (!menu || document.getElementById('is-wand-item')) {
        return Boolean(menu);
    }

    const item = document.createElement('div');
    item.id = 'is-wand-item';
    item.className = 'is-wand-item';
    item.setAttribute('role', 'button');
    item.tabIndex = 0;
    item.innerHTML = `
        <div class="extensionsMenuExtensionButton fa-solid ${MENU_ICON}" aria-hidden="true"></div>
        <span>${MENU_LABEL}</span>`;

    const trigger = () => openEditor();
    item.addEventListener('click', trigger);
    item.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            trigger();
        }
    });

    menu.append(item);
    return true;
}

function waitForWandMenu(attempt = 0) {
    if (addWandMenuItem() || attempt > 60) {
        return;
    }
    window.setTimeout(() => waitForWandMenu(attempt + 1), 250);
}

/* -------------------------------------------------------------------- editor */

let openPopup = null;

function fieldValue(root, selector) {
    return root.querySelector(selector)?.value ?? '';
}

/** Small inner-self card: name, mood, look, outfit and the three stats. */
function renderCardPreview(card) {
    const host = document.querySelector('.is-popup #is-card-preview');
    if (!host) {
        return;
    }
    if (!card || typeof card !== 'object') {
        host.hidden = true;
        host.innerHTML = '';
        return;
    }
    const esc = value => escapeHtml(String(value ?? ''));
    const bar = (label, value) => {
        const pct = Math.max(0, Math.min(100, Number(value) || 0));
        return `<div class="is-card-stat"><span>${esc(label)}</span><div class="is-card-bar"><i style="width:${pct}%"></i></div><b>${pct}</b></div>`;
    };
    host.hidden = false;
    const shownName = String(getContext().name2 || '').trim() || card.name || 'Inner self';
    host.innerHTML = `<div class="is-card-head"><b>${esc(shownName)}</b><span>${esc(card.mood || '')}</span></div>`
        + (card.look ? `<div class="is-card-line"><i>look:</i> ${esc(card.look)}</div>` : '')
        + (card.outfit ? `<div class="is-card-line"><i>outfit:</i> ${esc(card.outfit)}</div>` : '')
        + `<div class="is-card-stats">${bar('desire', card.stats?.desire)}${bar('restraint', card.stats?.restraint)}${bar('takeover', card.stats?.takeover)}</div>`;
}

async function openEditor() {
    if (openPopup) {
        return;
    }

    const settings = getSettings();
    const html = await renderExtensionTemplateAsync(EXTENSION_FOLDER, 'modal');
    const popup = new Popup(html, POPUP_TYPE.TEXT, '', {
        wide: true,
        large: true,
        allowVerticalScrolling: true,
        okButton: false,
        cancelButton: false,
        animation: 'fast',
    });

    popup.dlg.classList.add('is-popup');
    popup.dlg.setAttribute('aria-label', 'Inner Selves');
    openPopup = popup;
    popup.dlg.addEventListener('close', () => {
        if (openPopup === popup) {
            openPopup = null;
        }
    });

    const close = () => {
        openPopup = null;
        popup.complete(POPUP_RESULT.CANCELLED);
    };

    const root = popup.content.querySelector('.is-app');
    const el = {
        kind: root.querySelector('#is-field-kind'),
        goal: root.querySelector('#is-field-goal'),
        rules: root.querySelector('#is-field-rules'),
        format: root.querySelector('#is-field-format'),
        color: root.querySelector('#is-field-color'),
        label: root.querySelector('#is-field-label'),
        autoColors: root.querySelector('#is-field-autocolors'),
        depth: root.querySelector('#is-field-depth'),
        pressure: root.querySelector('#is-field-pressure'),
        pressureStep: root.querySelector('#is-field-step'),
        preview: root.querySelector('#is-preview'),
        previewMeta: root.querySelector('#is-preview-meta'),
        roomProfile: root.querySelector('#is-field-room-profile'),
        roomTail: root.querySelector('#is-field-room-tail'),
        roomHistory: root.querySelector('#is-field-room-history'),
        roomMax: root.querySelector('#is-field-room-max'),
        roomBudget: root.querySelector('#is-field-room-budget'),
        roomMeta: root.querySelector('#is-room-meta'),
        memoryEvery: root.querySelector('#is-field-memory-every'),
        memoryKeep: root.querySelector('#is-field-memory-keep'),
        memoryTokens: root.querySelector('#is-field-memory-tokens'),
        memoryInject: root.querySelector('#is-field-memory-inject'),
        memoryMeta: root.querySelector('#is-memory-meta'),
        charName: root.querySelector('#is-char-name'),
        custom: root.querySelector('#is-char-custom'),
        notes: root.querySelector('#is-field-notes'),
        forge: root.querySelector('#is-forge-run'),
        forgeLabel: root.querySelector('#is-forge-label'),
        clearOverride: root.querySelector('#is-forge-clear'),
        close: root.querySelector('#is-close'),
        reset: root.querySelector('#is-reset'),
        save: root.querySelector('#is-save'),
    };

    const avatar = activeAvatar();
    const currentName = getContext().name2 || getContext().characters?.[getContext().characterId]?.name || 'this character';
    const existingOverride = getOverride(settings);
    const globalKind = settings.kind;
    const globalGoal = settings.goal;

    el.kind.value = existingOverride?.kind || globalKind;
    el.goal.value = existingOverride?.goal || globalGoal;
    el.notes.value = existingOverride?.notes || '';
    if (el.charName) {
        el.charName.textContent = String(currentName);
    }
    el.custom.checked = Boolean(existingOverride);
    el.notes.disabled = !el.custom.checked;
    renderCardPreview(existingOverride?.card || getChatState(false)?.innerCard || null);
    el.rules.value = settings.rules;
    el.format.value = settings.format;
    el.color.value = safeColor(settings.color, DEFAULT_COLOR);
    el.label.value = settings.label;
    el.autoColors.checked = settings.autoColors;
    el.depth.value = String(settings.depth);
    el.pressure.checked = settings.pressure;
    el.pressureStep.value = String(settings.pressureStep);

    const roomProfiles = getContext().extensionSettings?.connectionManager?.profiles ?? [];
    el.roomProfile.innerHTML = '';
    const mainOption = document.createElement('option');
    mainOption.value = '';
    mainOption.textContent = 'Main chat connection';
    el.roomProfile.append(mainOption);
    for (const profile of roomProfiles) {
        const option = document.createElement('option');
        option.value = profile.id;
        option.textContent = profile.name || 'Connection profile';
        el.roomProfile.append(option);
    }
    el.roomProfile.value = roomProfiles.some(profile => profile.id === settings.roomProfile) ? settings.roomProfile : '';
    el.roomTail.value = String(settings.roomTail);
    el.roomHistory.value = String(settings.roomHistory);
    el.roomMax.value = String(settings.roomMaxTokens);
    el.roomBudget.value = String(settings.roomBudget);
    el.memoryEvery.value = String(settings.memoryEvery);
    el.memoryKeep.value = String(settings.memoryKeepRecent);
    el.memoryTokens.value = String(settings.memoryMaxTokens);
    el.memoryInject.checked = Boolean(settings.memoryInject);

    const updatePreview = () => {
        const state = getChatState(false);
        const pressure = state ? state.pressure : 0;
        const text = buildInjection({
            kind: el.kind.value,
            goal: el.goal.value,
            rules: el.rules.value,
            format: el.format.value,
            pressure,
            pressureOn: el.pressure.checked,
        });
        el.preview.textContent = text || '(nothing would be injected — every field is empty)';
        el.previewMeta.textContent = `~${estimateTokens(text)} tokens · depth ${Math.round(Number(el.depth.value) || 0)} · pressure ${el.pressure.checked ? `${pressure}/100` : 'off'}`;
        el.roomMeta.textContent = Number(el.roomMax.value) > 0 ? `reply cap ${Math.round(Number(el.roomMax.value))} tokens` : 'reply cap: none';
        el.memoryMeta.textContent = `~${Math.max(0, Math.round(Number(el.memoryTokens.value) || 0))} tokens`;
    };

    root.querySelectorAll('textarea, input, select').forEach(input => {
        input.addEventListener('input', updatePreview);
        input.addEventListener('change', updatePreview);
    });
    el.close.addEventListener('click', close);

    const collectOverride = (patch = {}) => {
        const current = (avatar && settings.characterOverrides[avatar]) || {};
        return {
            enabled: true,
            ...current,
            kind: el.kind.value,
            goal: el.goal.value,
            notes: el.notes.value,
            ...patch,
        };
    };

    el.custom.addEventListener('change', () => {
        el.notes.disabled = !el.custom.checked;
        if (!el.custom.checked) {
            el.kind.value = globalKind;
            el.goal.value = globalGoal;
            el.notes.value = '';
        }
        updatePreview();
    });

    el.clearOverride.addEventListener('click', () => {
        el.custom.checked = false;
        el.notes.disabled = true;
        el.kind.value = globalKind;
        el.goal.value = globalGoal;
        el.notes.value = '';
        if (avatar) {
            delete settings.characterOverrides[avatar];
            getContext().saveSettingsDebounced();
            refreshInjection();
        }
        updatePreview();
        toastr.info(`${currentName} now uses the global inner self.`, 'Inner Selves');
    });

    el.forge.addEventListener('click', async () => {
        const context = getContext();
        const character = context.characters?.[context.characterId];
        if (!character) {
            toastr.warning('Open a character chat first.', 'Inner Selves');
            return;
        }
        el.forge.disabled = true;
        el.forgeLabel.textContent = 'Building from card…';
        try {
            const { system, prompt } = buildForgePrompt({ character, userName: context.name1 || 'you' });
            const raw = await callTextModel({
                settings,
                messages: [{ role: 'system', content: system }, { role: 'user', content: prompt }],
                system,
                prompt,
                maxTokens: null,
            });
            const result = parseForgeReply(raw);
            if (!result.kind && !result.goal) {
                throw new Error('The model returned nothing usable.');
            }
            const card = parseForgeCard(raw, { charName: currentName });
            el.custom.checked = true;
            el.notes.disabled = false;
            el.kind.value = result.kind || el.kind.value;
            el.goal.value = result.goal || el.goal.value;
            el.notes.value = result.notes.join('\n');
            if (avatar) {
                settings.characterOverrides[avatar] = { ...collectOverride(), card };
                context.saveSettingsDebounced();
                refreshInjection();
            }
            renderCardPreview(card);
            updatePreview();
            toastr.success(`Inner self built for ${currentName}.`, 'Inner Selves');
        } catch (error) {
            console.error('[Inner Selves] Forge failed', error);
            toastr.error(String(error?.message || error), 'Inner Selves');
        } finally {
            el.forge.disabled = false;
            el.forgeLabel.textContent = 'Build inner self from card';
        }
    });

    el.reset.addEventListener('click', () => {
        el.kind.value = DEFAULTS.kind;
        el.goal.value = DEFAULTS.goal;
        el.rules.value = DEFAULTS.rules;
        el.format.value = DEFAULTS.format;
        el.color.value = DEFAULTS.color;
        el.label.value = DEFAULTS.label;
        el.autoColors.checked = DEFAULTS.autoColors;
        el.depth.value = String(DEFAULTS.depth);
        el.pressure.checked = DEFAULTS.pressure;
        el.pressureStep.value = String(DEFAULTS.pressureStep);
        el.custom.checked = false;
        el.notes.value = '';
        el.notes.disabled = true;
        el.roomProfile.value = '';
        el.roomTail.value = String(DEFAULTS.roomTail);
        el.roomHistory.value = String(DEFAULTS.roomHistory);
        el.roomMax.value = String(DEFAULTS.roomMaxTokens);
        el.roomBudget.value = String(DEFAULTS.roomBudget);
        el.memoryEvery.value = String(DEFAULTS.memoryEvery);
        el.memoryKeep.value = String(DEFAULTS.memoryKeepRecent);
        el.memoryTokens.value = String(DEFAULTS.memoryMaxTokens);
        el.memoryInject.checked = Boolean(DEFAULTS.memoryInject);
        updatePreview();
        toastr.info('Defaults restored. Press Save to keep them.', 'Inner Selves');
    });

    el.save.addEventListener('click', () => {
        const patch = {
            format: el.format.value,
            color: safeColor(el.color.value, DEFAULT_COLOR),
            label: el.label.value.trim() || DEFAULT_LABEL,
            autoColors: el.autoColors.checked,
            depth: Math.min(20, Math.max(0, Math.round(Number(el.depth.value) || 0))),
            pressure: el.pressure.checked,
            pressureStep: Math.min(10, Math.max(1, Math.round(Number(el.pressureStep.value) || DEFAULT_PRESSURE_STEP))),
            roomProfile: el.roomProfile.value,
            roomTail: Math.min(8, Math.max(0, Math.round(Number(el.roomTail.value) || 0))),
            roomHistory: Math.min(6, Math.max(0, Math.round(Number(el.roomHistory.value) || 0))),
            roomMaxTokens: Math.min(4000, Math.max(0, Math.round(Number(el.roomMax.value) || 0))),
            roomBudget: Math.min(6000, Math.max(300, Math.round(Number(el.roomBudget.value) || ROOM_DEFAULTS.roomBudget))),
            memoryEvery: Math.min(60, Math.max(2, Math.round(Number(el.memoryEvery.value) || MEMORY_DEFAULTS.memoryEvery))),
            memoryKeepRecent: Math.min(40, Math.max(0, Math.round(Number(el.memoryKeep.value) || 0))),
            memoryMaxTokens: Math.min(800, Math.max(60, Math.round(Number(el.memoryTokens.value) || MEMORY_DEFAULTS.memoryMaxTokens))),
            memoryInject: el.memoryInject.checked,
        };

        if (el.custom.checked && avatar) {
            patch.characterOverrides = { ...settings.characterOverrides, [avatar]: collectOverride() };
        } else {
            patch.kind = el.kind.value;
            patch.goal = el.goal.value;
            patch.rules = el.rules.value;
            if (avatar) {
                const rest = { ...settings.characterOverrides };
                delete rest[avatar];
                patch.characterOverrides = rest;
            }
        }
        if (!el.custom.checked && !patch.rules) {
            patch.rules = el.rules.value;
        }

        patchSettings(patch);
        toastr.success('Inner selves updated.', 'Inner Selves');
        close();
    });

    const onKeydown = event => {
        if (event.key === 'Escape') {
            event.stopPropagation();
            close();
        }
    };
    root.addEventListener('keydown', onKeydown);

    updatePreview();
    void popup.show();
}

/* -------------------------------------------------------------------- boot */

async function bootstrap() {
    getSettings();
    const context = getContext();
    const types = context.event_types ?? {};
    const on = (name, handler) => {
        if (types[name]) {
            context.eventSource.on(types[name], handler);
        }
    };

    installFormatterHook();

    try {
        await renderSettingsPanel();
    } catch (error) {
        console.error('[Inner Selves] Could not render the settings panel', error);
    }

    waitForWandMenu();

    on('APP_READY', () => {
        refreshInjection();
        renderReadout();
        updateMemoryReadout();
    });
    const onChatSwitch = () => {
        refreshInjection();
        renderReadout();
        updateMemoryReadout();
        roomQueue = Promise.resolve();
    };
    on('CHAT_CHANGED', onChatSwitch);
    on('CHAT_LOADED', onChatSwitch);
    on('GENERATION_STARTED', () => {
        refreshInjection();
    });
    on('MESSAGE_RECEIVED', (messageId, type) => onMessageReceived(messageId, type));
    on('MESSAGE_SENT', () => {
        autoForgeIfNeeded();
    });
    on('MESSAGE_SWIPED', () => {
        const settings = getSettings();
        if (!settings.enabled || !settings.roomAuto) {
            return;
        }
        window.setTimeout(() => scheduleRoomScene(latestAssistantIndex(), false), 500);
    });

    refreshInjection();
    renderReadout();
    updateMemoryReadout();
}

jQuery(() => {
    bootstrap().catch(error => console.error('[Inner Selves] Failed to start', error));
});

export { MENU_LABEL };
