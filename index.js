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
    buildRoomTranscript,
    clampRoomSettings,
    clampText,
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
import { buildForgePrompt, parseForgeReply } from './src/forge.js';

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
    if (override && (override.kind || override.goal)) {
        return { kind: override.kind || settings.kind, goal: override.goal || settings.goal, notes: override.notes || '' };
    }
    return { kind: settings.kind, goal: settings.goal, notes: '' };
}

function patchSettings(patch) {
    Object.assign(getSettings(), patch);
    getContext().saveSettingsDebounced();
    refreshInjection();
    renderReadout();
    if ('roomInline' in patch || 'injectMainChat' in patch) {
        refreshInlineMessages();
    }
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

/** Re-renders character messages so inline room blocks appear, update or disappear. */
function refreshInlineMessages() {
    const context = getContext();
    const chat = context.chat || [];
    if (typeof context.updateMessageBlock !== 'function') {
        return;
    }
    for (let index = chat.length - 1; index >= 0; index -= 1) {
        const message = chat[index];
        if (message && !message.is_user && !message.is_system) {
            try {
                context.updateMessageBlock(index, message);
            } catch (error) {
                /* message may not be rendered yet */
            }
        }
    }
}

/** Animated HTML block that shows a room scene inside the main chat message it belongs to. */
function inlineSceneHtml(sceneText, settings, charName) {
    const entries = parseRoomReply(sceneText, { charNames: [charName] });
    if (!entries.length) {
        return '';
    }
    const tone = safeColor(settings.color, DEFAULT_COLOR);
    const isHex6 = /^#[0-9a-f]{6}$/i.test(tone);
    const border = isHex6 ? `${tone}73` : tone;
    const tint = isHex6 ? `${tone}26` : 'rgba(143,75,255,0.14)';

    const lines = entries.map(entry => {
        if (entry.kind === 'inner') {
            const label = settings.label.replace(/\{name\}/g, entry.name).replace(/\{char\}/g, entry.name);
            const color = colorFor(entry.name, charName, settings.color, settings.autoColors);
            const text = escapeHtml(entry.text).replace(/\n/g, '<br>');
            return `<div class="note-is-room-line note-is-room-inner" style="margin:3px 0;"><span style="color:${color}"><i><b>${escapeHtml(label)}:</b> ${text}</i></span></div>`;
        }
        if (entry.kind === 'char') {
            return `<div class="note-is-room-line note-is-room-char" style="margin:3px 0;"><b>${escapeHtml(entry.name)}:</b> ${escapeHtml(entry.text)}</div>`;
        }
        return `<div class="note-is-room-line note-is-room-narr" style="margin:3px 0;opacity:0.82;"><i>${escapeHtml(entry.text).replace(/\n/g, '<br>')}</i></div>`;
    }).join('');

    return `<div class="note-is-room" style="margin-top:10px;padding:10px 12px;border-radius:12px;border:1px solid ${border};background:linear-gradient(180deg, ${tint}, rgba(0,0,0,0.16));"><div class="note-is-room-head" style="font-size:0.7em;letter-spacing:0.14em;text-transform:uppercase;opacity:0.65;margin-bottom:4px;">✦ Inner Room</div><div class="note-is-room-body">${lines}</div></div>`;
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
        const messageChar = String(info.characterName || info.ch_name || '').trim();
        let output = mes;
        if (settings.injectMainChat) {
            output = renderInnerMarkers(output, {
                color: settings.color,
                label: settings.label,
                primaryName: messageChar,
                autoColors: settings.autoColors,
            });
        }
        if (settings.roomInline && Number.isInteger(info.messageId) && info.messageId >= 0) {
            const state = getChatState(false);
            const scenes = state && Array.isArray(state.room) ? state.room : [];
            const scene = scenes.find(item => Number(item.after) === info.messageId);
            if (scene && scene.text) {
                const block = inlineSceneHtml(scene.text, settings, messageChar);
                if (block) {
                    output += `\n\n${block}`;
                }
            }
        }
        return output;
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
let roomDock = null;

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

function roomConnectionLabel(settings) {
    const profiles = getContext().extensionSettings?.connectionManager?.profiles ?? [];
    const profile = settings.roomProfile ? profiles.find(item => item.id === settings.roomProfile) : null;
    if (profile) {
        return `profile: ${profile.name || 'Connection profile'}`;
    }
    if (settings.roomProfile) {
        return 'main connection (profile missing)';
    }
    return 'main connection';
}

function roomEntriesHtml(scene, settings, charName) {
    const entries = parseRoomReply(scene.text, { charNames: [charName] });
    const body = entries.length ? entries : [{ kind: 'narration', text: String(scene.text || '') }];

    return body.map(entry => {
        if (entry.kind === 'inner') {
            const label = settings.label.replace(/\{name\}/g, entry.name).replace(/\{char\}/g, entry.name);
            const tone = colorFor(entry.name, charName, settings.color, settings.autoColors);
            const text = escapeHtml(entry.text).replace(/\n/g, '<br>');
            return `<div class="is-room-turn is-inner"><span style="color:${tone}"><i><b>${escapeHtml(label)}:</b> ${text}</i></span></div>`;
        }
        if (entry.kind === 'char') {
            return `<div class="is-room-turn is-char"><b>${escapeHtml(entry.name)}:</b> ${escapeHtml(entry.text)}</div>`;
        }
        return `<div class="is-room-turn is-narr"><i>${escapeHtml(entry.text).replace(/\n/g, '<br>')}</i></div>`;
    }).join('');
}

function renderRoomLog() {
    if (!roomDock) {
        return;
    }
    const log = roomDock.querySelector('#is-room-log');
    if (!log) {
        return;
    }
    const settings = getSettings();
    const { charName } = roomNames();
    const scenes = getRoomScenes(false);

    if (!scenes.length) {
        log.innerHTML = '<div class="is-room-empty">The room is quiet.<br><span>Inner selves show up here after the next reply.</span></div>';
        return;
    }

    log.innerHTML = scenes.slice(-8).map(scene => `<div class="is-room-scene" data-after="${Number(scene.after) || 0}">${roomEntriesHtml(scene, settings, charName)}</div>`).join('');
    log.scrollTop = log.scrollHeight;
}

function setRoomStatus(text) {
    if (!roomDock) {
        return;
    }
    const status = roomDock.querySelector('#is-room-status');
    if (status) {
        status.textContent = text || '';
    }
}

function refreshRoomHeader() {
    if (!roomDock) {
        return;
    }
    const settings = getSettings();
    const { charName, userName } = roomNames();
    const sub = roomDock.querySelector('#is-room-sub');
    if (sub) {
        sub.textContent = `A quiet space inside ${charName}'s head. Inner ${charName} acts while ${charName} speaks — running by itself after each reply.`;
    }
    const cast = roomDock.querySelector('#is-room-cast');
    if (cast) {
        cast.innerHTML = [
            `<span class="is-room-chip"><i class="is-room-dot" style="background:${safeColor(settings.color, DEFAULT_COLOR)}"></i>Inner ${escapeHtml(charName)}</span>`,
            `<span class="is-room-chip">${escapeHtml(charName)}</span>`,
            `<span class="is-room-chip is-room-chip-user">${escapeHtml(userName)}</span>`,
        ].join('');
    }
}

function closeRoom() {
    if (!roomDock) {
        return;
    }
    roomDock.classList.remove('is-open');
    roomDock.hidden = true;
}

async function ensureRoomDock() {
    if (roomDock && roomDock.isConnected) {
        return roomDock;
    }
    const html = await renderExtensionTemplateAsync(EXTENSION_FOLDER, 'room');
    const host = document.createElement('div');
    host.innerHTML = html.trim();
    roomDock = host.firstElementChild;
    roomDock.hidden = true;
    document.body.append(roomDock);

    roomDock.querySelector('#is-room-close')?.addEventListener('click', () => closeRoom());
    roomDock.querySelector('#is-room-clear')?.addEventListener('click', () => {
        const state = getChatState(true);
        if (state) {
            state.room = [];
            delete state.roomEffect;
            getContext().saveMetadataDebounced();
            refreshInjection();
        }
        refreshInlineMessages();
        renderRoomLog();
        setRoomStatus('Cleared. New scenes appear after the next reply.');
    });
    roomDock.querySelector('#is-room-refresh')?.addEventListener('click', () => {
        if (roomBusy) {
            return;
        }
        scheduleRoomScene(null, true);
    });
    roomDock.addEventListener('keydown', event => {
        if (event.key === 'Escape') {
            closeRoom();
        }
    });

    refreshRoomHeader();
    renderRoomLog();
    makeRoomDraggable();
    placeRoomDock();
    return roomDock;
}

async function openRoom() {
    const { charName } = roomNames();
    if (!charName) {
        toastr.warning('Open a character chat first.', 'Inner Selves');
        return;
    }
    const settings = getSettings();
    await ensureRoomDock();
    roomDock.hidden = false;
    roomDock.classList.add('is-open');
    placeRoomDock();
    refreshRoomHeader();
    renderRoomLog();
    if (!roomDock.querySelector('#is-room-status')?.textContent) {
        setRoomStatus(`Auto-run after each reply · cap ${settings.roomMaxTokens} tokens · ${roomConnectionLabel(settings)}`);
    }
}

/** Generic text call: chosen Connection Manager profile first, main connection as fallback. Retries once with a doubled cap when a reply comes back empty (reasoning models can spend a small cap entirely on thoughts). */
async function callTextModel({ settings, messages, system, prompt, maxTokens }) {
    const context = getContext();
    const profiles = context.extensionSettings?.connectionManager?.profiles ?? [];
    const profile = settings.roomProfile ? profiles.find(item => item.id === settings.roomProfile) : null;
    const caps = [maxTokens, Math.min(1000, Math.max(maxTokens * 2, maxTokens + 120))];

    if (profile) {
        let shared = null;
        try {
            shared = await import('../../shared.js');
        } catch (error) {
            console.error('[Inner Selves] Connection Manager module unavailable', error);
        }
        if (shared) {
            for (const cap of caps) {
                try {
                    const result = await shared.ConnectionManagerRequestService.sendRequest(profile.id, messages, cap, {
                        stream: false,
                        extractData: true,
                        includePreset: false,
                        includeInstruct: false,
                    });
                    const text = extractModelText(result);
                    if (text) {
                        return text;
                    }
                    console.warn(`[Inner Selves] Empty reply from profile "${profile.name || profile.id}" at ${cap} tokens — retrying larger.`);
                } catch (error) {
                    const message = String(error?.message || error);
                    if (cap === caps[0] && /max[_ ]?tokens|max output|at least|too small/i.test(message)) {
                        console.warn('[Inner Selves] Profile rejected the small token cap — retrying larger.', message);
                        continue;
                    }
                    console.error('[Inner Selves] Connection profile call failed, falling back to the main connection', error);
                    toastr.warning('Connection profile failed — using the main chat connection this time.', 'Inner Selves');
                    break;
                }
            }
        }
    }

    for (const cap of caps) {
        const raw = await context.generateRaw({ systemPrompt: system, prompt, responseLength: cap });
        const text = extractModelText(raw);
        if (text) {
            return text;
        }
    }
    return '';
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
    const state = getChatState(true);
    if (!state) {
        return;
    }

    const scenes = getRoomScenes(true);
    const history = scenes
        .filter(scene => Number(scene.after) < target)
        .slice(-Math.max(0, settings.roomHistory))
        .map(scene => scene.text);
    const tail = tailFromChat(chat.slice(0, target + 1), { charName, userName }, settings.roomTail);
    const memory = state.memory && typeof state.memory === 'object' ? state.memory : null;
    const prompt = effectivePrompt(settings);
    const system = buildRoomSystem({
        charName,
        userName,
        kind: prompt.kind,
        goal: prompt.goal,
        characterNotes: prompt.notes,
        pressureLine: settings.pressure ? pressureLine(state.pressure) : '',
        summary: memory?.text || '',
        facts: memory?.facts || [],
    });
    const task = roomTask({ charName, userName });
    const request = buildRoomMessages({ system, tail, scenes: history, historyLimit: settings.roomHistory, budgetTokens: settings.roomBudget, task });
    const { transcript } = buildRoomTranscript({ tail, scenes: history, historyLimit: settings.roomHistory, budgetTokens: settings.roomBudget, task });

    if (roomDock) {
        setRoomStatus('The room is moving…');
    }

    let raw = '';
    try {
        raw = await callTextModel({ settings, messages: request.messages, system, prompt: transcript, maxTokens: settings.roomMaxTokens });
    } catch (error) {
        console.error('[Inner Selves] Room scene failed', error);
        if (manual) {
            toastr.error(String(error?.message || error), 'Inner Selves');
        }
        if (roomDock) {
            setRoomStatus('The room is quiet — the scene failed.');
        }
        return;
    }

    const text = String(raw ?? '').trim();
    if (!text) {
        if (roomDock) {
            setRoomStatus('The room gave no answer.');
        }
        return;
    }

    const existing = scenes.findIndex(scene => Number(scene.after) === target);
    const scene = { after: target, text, at: Date.now() };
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
    // Digest for the main chat prompt (what the inner self just did).
    if (settings.roomEffect) {
        const digest = buildRoomEffect({ scene: text, charName });
        if (digest) {
            state.roomEffect = { text: digest, after: target, at: Date.now() };
        }
    } else {
        delete state.roomEffect;
    }
    context.saveMetadataDebounced();
    refreshInjection();

    if (settings.roomShow) {
        await ensureRoomDock();
        if (roomDock) {
            roomDock.hidden = false;
            roomDock.classList.add('is-open');
            placeRoomDock();
        }
    }
    if (settings.roomInline) {
        refreshInlineMessages();
    }
    refreshRoomHeader();
    renderRoomLog();
    if (roomDock) {
        setRoomStatus(`scene after message ${target + 1} · ~${request.tokens} tokens in · cap ${settings.roomMaxTokens} out · ${roomConnectionLabel(settings)}`);
    }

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
    const scenes = getRoomScenes(false);
    const lines = usable.slice(range.from, range.to).map(({ message, index }) => {
        const base = summaryLine(message, { charName, userName, maxChars: 600 });
        const scene = scenes.find(item => Number(item.after) === index);
        return scene && scene.text ? `${base} [Inner Room: ${clampText(scene.text, 170)}]` : base;
    });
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

/* --------------------------------------------------------- drag the room dock */

function clampRoomPosition(left, top) {
    if (!roomDock) {
        return { left, top };
    }
    const rect = roomDock.getBoundingClientRect();
    const width = rect.width || 380;
    return {
        left: Math.min(Math.max(0, left), Math.max(0, window.innerWidth - Math.min(width, 80))),
        top: Math.min(Math.max(0, top), Math.max(0, window.innerHeight - 48)),
    };
}

/**
 * Positions the dock with explicit top/left pixels. SillyTavern's mobile layout
 * puts a transform on <html>, which makes bottom/right anchoring of fixed
 * elements resolve against a zero-height box — so the coordinates are computed here.
 */
function placeRoomDock() {
    if (!roomDock) {
        return;
    }
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    if (vw <= 700) {
        roomDock.classList.remove('is-dragged');
        roomDock.style.left = '8px';
        roomDock.style.width = `${Math.max(240, vw - 16)}px`;
        roomDock.style.top = '0px';
        const height = Math.min(roomDock.getBoundingClientRect().height || 320, Math.round(vh * 0.56));
        roomDock.style.top = `${Math.max(8, vh - 70 - height)}px`;
        return;
    }

    roomDock.style.width = 'min(380px, calc(100vw - 24px))';
    const settings = getSettings();
    const pos = settings.roomPos;
    if (pos && typeof pos === 'object' && Number.isFinite(Number(pos.left)) && Number.isFinite(Number(pos.top))) {
        const clamped = clampRoomPosition(Number(pos.left), Number(pos.top));
        roomDock.classList.add('is-dragged');
        roomDock.style.left = `${Math.round(clamped.left)}px`;
        roomDock.style.top = `${Math.round(clamped.top)}px`;
        return;
    }

    roomDock.classList.remove('is-dragged');
    roomDock.style.top = '0px';
    const rect = roomDock.getBoundingClientRect();
    const width = rect.width || 380;
    const height = rect.height || 360;
    roomDock.style.left = `${Math.max(8, vw - width - 14)}px`;
    roomDock.style.top = `${Math.max(8, vh - height - 86)}px`;
}

function makeRoomDraggable() {
    if (!roomDock) {
        return;
    }
    const header = roomDock.querySelector('.is-head');
    if (!header) {
        return;
    }
    let drag = null;

    header.addEventListener('pointerdown', event => {
        if (window.innerWidth <= 700 || event.button > 0 || event.target.closest('button')) {
            return;
        }
        const rect = roomDock.getBoundingClientRect();
        drag = { dx: event.clientX - rect.left, dy: event.clientY - rect.top, id: event.pointerId };
        roomDock.classList.add('is-dragging', 'is-dragged');
        header.setPointerCapture?.(event.pointerId);
        event.preventDefault();
    });
    header.addEventListener('pointermove', event => {
        if (!drag || event.pointerId !== drag.id) {
            return;
        }
        const settings = getSettings();
        const clamped = clampRoomPosition(event.clientX - drag.dx, event.clientY - drag.dy);
        roomDock.style.left = `${Math.round(clamped.left)}px`;
        roomDock.style.top = `${Math.round(clamped.top)}px`;
    });
    const end = event => {
        if (!drag || (event && event.pointerId !== undefined && event.pointerId !== drag.id)) {
            return;
        }
        drag = null;
        roomDock.classList.remove('is-dragging');
        const settings = getSettings();
        const rect = roomDock.getBoundingClientRect();
        settings.roomPos = { left: Math.round(rect.left), top: Math.round(rect.top) };
        getContext().saveSettingsDebounced();
    };
    header.addEventListener('pointerup', end);
    header.addEventListener('pointercancel', end);
    window.addEventListener('resize', () => {
        if (roomDock && roomDock.classList.contains('is-dragged')) {
            placeRoomDock();
        }
    });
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
            maxTokens: 420,
        });
        const result = parseForgeReply(raw);
        if (!result.kind && !result.goal && !result.notes.length) {
            return;
        }
        settings.characterOverrides[avatar] = {
            enabled: true,
            kind: result.kind || settings.kind,
            goal: result.goal || settings.goal,
            notes: result.notes.join('\n'),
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
    document.querySelector('#is-open-room')?.addEventListener('click', () => openRoom());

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
    bindToggle('#is-room-show', 'roomShow');
    bindToggle('#is-room-inline', 'roomInline');
    bindToggle('#is-room-effect', 'roomEffect');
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
        el.roomMeta.textContent = `reply cap ${Math.max(0, Math.round(Number(el.roomMax.value) || 0))} tokens`;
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
                maxTokens: 420,
            });
            const result = parseForgeReply(raw);
            if (!result.kind && !result.goal) {
                throw new Error('The model returned nothing usable.');
            }
            el.custom.checked = true;
            el.notes.disabled = false;
            el.kind.value = result.kind || el.kind.value;
            el.goal.value = result.goal || el.goal.value;
            el.notes.value = result.notes.join('\n');
            if (avatar) {
                settings.characterOverrides[avatar] = collectOverride();
                context.saveSettingsDebounced();
                refreshInjection();
            }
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
            roomMaxTokens: Math.min(1000, Math.max(40, Math.round(Number(el.roomMax.value) || ROOM_DEFAULTS.roomMaxTokens))),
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
        if (roomDock) {
            refreshRoomHeader();
            renderRoomLog();
            setRoomStatus('');
        }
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
