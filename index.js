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
    renderInnerMarkers,
    safeColor,
    tierFor,
} from './src/inner.js';
import {
    ROOM_DEFAULTS,
    ROOM_HISTORY_CAP,
    buildRoomMessages,
    buildRoomSystem,
    buildRoomTranscript,
    clampRoomSettings,
    parseRoomReply,
    tailFromChat,
} from './src/room.js';

const EXTENSION_FOLDER = 'third-party/st-inner-selves';
const MODULE = 'innerSelves';
const PROMPT_KEY = 'st-inner-selves';
const MENU_ICON = 'fa-brain';
const MENU_LABEL = 'Inner Selves';

/** Position constants from SillyTavern's extension_prompt_types / extension_prompt_roles. */
const IN_CHAT = 1;
const ROLE_SYSTEM = 0;

const DEFAULTS = Object.freeze({
    enabled: true,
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
    settings.pressure = Boolean(settings.pressure);
    settings.autoColors = Boolean(settings.autoColors);
    settings.color = safeColor(settings.color, DEFAULT_COLOR);
    settings.label = String(settings.label || DEFAULT_LABEL);
    settings.depth = Math.min(20, Math.max(0, Math.round(Number(settings.depth) || 0)));
    settings.pressureStep = Math.min(10, Math.max(1, Math.round(Number(settings.pressureStep) || DEFAULT_PRESSURE_STEP)));
    Object.assign(settings, clampRoomSettings(settings));
    return settings;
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
            return;
        }

        const state = getChatState(false);
        const text = buildInjection({
            kind: settings.kind,
            goal: settings.goal,
            rules: settings.rules,
            format: settings.format,
            pressure: state ? state.pressure : 0,
            pressureOn: settings.pressure,
        });

        context.setExtensionPrompt(PROMPT_KEY, text, IN_CHAT, settings.depth, false, ROLE_SYSTEM);
    } catch (error) {
        console.error('[Inner Selves] Could not update the prompt injection', error);
    }
}

/* -------------------------------------------------------------- message hook */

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
        return renderInnerMarkers(mes, {
            color: settings.color,
            label: settings.label,
            primaryName: info.characterName ?? '',
            autoColors: settings.autoColors,
        });
    }, { stage: 'afterRegex', order: 50 });

    return true;
}

function onMessageReceived(messageId) {
    const context = getContext();
    const settings = getSettings();
    if (!settings.enabled || !settings.pressure) {
        return;
    }

    const message = context.chat?.[messageId];
    if (!message || message.is_user || message.is_system || typeof message.mes !== 'string') {
        return;
    }
    if (!hasInnerMarker(message.mes)) {
        return;
    }

    const state = getChatState(true);
    if (!state) {
        return;
    }
    const next = clampPressure(state.pressure + settings.pressureStep);
    if (next === state.pressure) {
        return;
    }

    state.pressure = next;
    context.saveMetadataDebounced();
    refreshInjection();
    renderReadout();
}

/* ---------------------------------------------------------------- inner room */

let roomPopup = null;
let roomBusy = false;

function roomNames() {
    const context = getContext();
    const character = context.characters?.[context.characterId];
    const charName = String(context.name2 || character?.name || '').trim();
    const userName = String(context.name1 || '').trim() || 'You';
    return { context, charName, userName };
}

function getRoomTurns(create = false) {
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
    return state.room;
}

function pushRoomTurn(role, text) {
    const state = getChatState(true);
    if (!state) {
        return null;
    }
    if (!Array.isArray(state.room)) {
        state.room = [];
    }
    const turn = { role, text: String(text ?? ''), at: Date.now() };
    state.room.push(turn);
    while (state.room.length > ROOM_HISTORY_CAP * 2) {
        state.room.shift();
    }
    getContext().saveMetadataDebounced();
    return turn;
}

function popRoomTurn() {
    const turns = getRoomTurns(false);
    if (turns.length && turns[turns.length - 1].role === 'user') {
        turns.pop();
        getContext().saveMetadataDebounced();
    }
}

function roomTurnHtml(turn, settings, charName, userName) {
    if (turn.role === 'user') {
        return `<div class="is-room-turn is-user"><div class="is-room-who">${escapeHtml(userName)}</div><div class="is-room-text">${escapeHtml(turn.text)}</div></div>`;
    }

    return parseRoomReply(turn.text, { charNames: [charName] }).map(entry => {
        if (entry.kind === 'inner') {
            const label = settings.label.replace(/\{name\}/g, entry.name).replace(/\{char\}/g, entry.name);
            const tone = colorFor(entry.name, charName, settings.color, settings.autoColors);
            return `<div class="is-room-turn is-inner"><span style="color:${tone}"><i><b>${escapeHtml(label)}:</b> ${escapeHtml(entry.text)}</i></span></div>`;
        }
        if (entry.kind === 'char') {
            return `<div class="is-room-turn is-char"><b>${escapeHtml(entry.name)}:</b> ${escapeHtml(entry.text)}</div>`;
        }
        return `<div class="is-room-turn is-narr"><i>${escapeHtml(entry.text).replace(/\n/g, '<br>')}</i></div>`;
    }).join('');
}

function renderRoomLog() {
    const log = document.querySelector('#is-room-log');
    if (!log) {
        return;
    }
    const settings = getSettings();
    const { charName, userName } = roomNames();
    const turns = getRoomTurns(false);

    if (!turns.length) {
        log.innerHTML = '<div class="is-room-empty">The room is quiet.<br><span>Say something, or let them act.</span></div>';
        return;
    }

    log.innerHTML = turns.slice(-40).map(turn => roomTurnHtml(turn, settings, charName, userName)).join('');
    log.scrollTop = log.scrollHeight;
}

function setRoomStatus(text) {
    const status = document.querySelector('#is-room-status');
    if (status) {
        status.textContent = text || '';
    }
}

function setRoomBusy(busy) {
    roomBusy = busy;
    const send = document.querySelector('#is-room-send');
    const label = document.querySelector('#is-room-send-label');
    const input = document.querySelector('#is-room-input');
    const nudge = document.querySelector('#is-room-nudge');
    if (send) send.disabled = busy;
    if (nudge) nudge.disabled = busy;
    if (input) input.disabled = busy;
    if (label) label.textContent = busy ? 'Sending…' : 'Send';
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

/**
 * One room call. A chosen Connection Manager profile is used directly so a
 * cheaper model can carry the room; otherwise the main chat connection is used.
 */
async function callRoomModel({ settings, request, system, tail, turns, userText, userName }) {
    const context = getContext();
    const profiles = context.extensionSettings?.connectionManager?.profiles ?? [];
    const profile = settings.roomProfile ? profiles.find(item => item.id === settings.roomProfile) : null;

    if (profile) {
        try {
            const module = await import('../../shared.js');
            const result = await module.ConnectionManagerRequestService.sendRequest(profile.id, request.messages, settings.roomMaxTokens, {
                stream: false,
                extractData: true,
                includePreset: false,
                includeInstruct: false,
            });
            if (typeof result === 'string') {
                return result;
            }
            return String(result?.content ?? result?.text ?? '');
        } catch (error) {
            console.error('[Inner Selves] Room profile call failed, falling back to the main connection', error);
            toastr.warning('Room profile failed — using the main chat connection this time.', 'Inner Selves');
        }
    }

    const { transcript } = buildRoomTranscript({
        tail,
        turns,
        userText,
        historyLimit: settings.roomHistory,
        budgetTokens: settings.roomBudget,
        userName,
    });
    const raw = await context.generateRaw({ systemPrompt: system, prompt: transcript, responseLength: settings.roomMaxTokens });
    return String(raw ?? '');
}

async function sendRoomMessage(rawText, { nudge = false } = {}) {
    if (roomBusy) {
        return;
    }
    const settings = getSettings();
    const { context, charName, userName } = roomNames();
    if (!charName) {
        toastr.warning('Open a character chat first.', 'Inner Selves');
        return;
    }

    const input = document.querySelector('#is-room-input');
    const text = String(rawText ?? '').trim() || (nudge ? `(${userName} waits quietly, giving them room to act.)` : '');
    if (!text) {
        return;
    }

    const history = getRoomTurns(false).slice();
    pushRoomTurn('user', text);
    renderRoomLog();
    setRoomBusy(true);
    setRoomStatus('They are listening…');

    const tail = tailFromChat(context.chat || [], { charName, userName }, settings.roomTail);
    const system = buildRoomSystem({ charName, userName, kind: settings.kind, goal: settings.goal });
    const request = buildRoomMessages({
        system,
        tail,
        turns: history,
        userText: text,
        historyLimit: settings.roomHistory,
        budgetTokens: settings.roomBudget,
    });

    try {
        const raw = await callRoomModel({ settings, request, system, tail, turns: history, userText: text, userName });
        const cleaned = String(raw ?? '').trim();
        if (!cleaned) {
            throw new Error('The room got no answer.');
        }
        pushRoomTurn('assistant', cleaned);
        setRoomStatus(`~${request.tokens} tokens in · cap ${settings.roomMaxTokens} out · ${roomConnectionLabel(settings)}`);
        if (input && !nudge) {
            input.value = '';
        }
    } catch (error) {
        popRoomTurn();
        if (input && !nudge) {
            input.value = text;
        }
        toastr.error(String(error?.message || error), 'Inner Selves');
        setRoomStatus('');
    } finally {
        setRoomBusy(false);
        renderRoomLog();
    }
}

async function openRoom() {
    if (roomPopup) {
        return;
    }
    const { context, charName, userName } = roomNames();
    if (!charName) {
        toastr.warning('Open a character chat first.', 'Inner Selves');
        return;
    }
    const settings = getSettings();
    const html = await renderExtensionTemplateAsync(EXTENSION_FOLDER, 'room');
    const popup = new Popup(html, POPUP_TYPE.TEXT, '', {
        wide: true,
        large: false,
        allowVerticalScrolling: true,
        okButton: false,
        cancelButton: false,
        animation: 'fast',
    });

    popup.dlg.classList.add('is-popup', 'is-room-popup');
    popup.dlg.setAttribute('aria-label', 'Inner Room');
    roomPopup = popup;
    popup.dlg.addEventListener('close', () => {
        if (roomPopup === popup) {
            roomPopup = null;
        }
    });

    const root = popup.content.querySelector('.is-room');
    const input = root.querySelector('#is-room-input');
    const close = () => {
        if (roomPopup === popup) {
            roomPopup = null;
        }
        popup.complete(POPUP_RESULT.CANCELLED);
    };

    root.querySelector('#is-room-close').addEventListener('click', close);
    root.querySelector('#is-room-sub').textContent = `A quiet space inside ${charName}'s head. Inner ${charName} can act here — ${charName} can answer them, and so can you.`;
    root.querySelector('#is-room-cast').innerHTML = [
        `<span class="is-room-chip"><i class="is-room-dot" style="background:${safeColor(settings.color, DEFAULT_COLOR)}"></i>Inner ${escapeHtml(charName)}</span>`,
        `<span class="is-room-chip">${escapeHtml(charName)}</span>`,
        `<span class="is-room-chip">${escapeHtml(userName)}</span>`,
    ].join('');

    root.querySelector('#is-room-send').addEventListener('click', () => sendRoomMessage(input.value));
    root.querySelector('#is-room-nudge').addEventListener('click', () => sendRoomMessage('', { nudge: true }));
    root.querySelector('#is-room-clear').addEventListener('click', () => {
        const state = getChatState(true);
        if (state) {
            state.room = [];
            context.saveMetadataDebounced();
        }
        renderRoomLog();
        setRoomStatus(`Reply cap ${settings.roomMaxTokens} tokens · ${roomConnectionLabel(settings)}`);
    });
    input.addEventListener('keydown', event => {
        if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault();
            sendRoomMessage(input.value);
        }
    });
    root.addEventListener('keydown', event => {
        if (event.key === 'Escape') {
            event.stopPropagation();
            close();
        }
    });

    renderRoomLog();
    setRoomBusy(false);
    setRoomStatus(`Reply cap ${settings.roomMaxTokens} tokens · ${roomConnectionLabel(settings)}`);
    void popup.show();
    // The dialog is not attached to the document until show() runs, so paint once it is.
    renderRoomLog();
    setRoomStatus(`Reply cap ${settings.roomMaxTokens} tokens · ${roomConnectionLabel(settings)}`);
    window.setTimeout(() => input?.focus(), 150);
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

    document.querySelector('#is-reset-pressure')?.addEventListener('click', () => {
        setPressure(0);
        toastr.info('Inner-self pressure reset for this chat.', 'Inner Selves');
    });

    renderReadout();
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
        close: root.querySelector('#is-close'),
        reset: root.querySelector('#is-reset'),
        save: root.querySelector('#is-save'),
    };

    el.kind.value = settings.kind;
    el.goal.value = settings.goal;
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
    };

    root.querySelectorAll('textarea, input, select').forEach(input => {
        input.addEventListener('input', updatePreview);
        input.addEventListener('change', updatePreview);
    });
    el.close.addEventListener('click', close);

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
        el.roomProfile.value = '';
        el.roomTail.value = String(DEFAULTS.roomTail);
        el.roomHistory.value = String(DEFAULTS.roomHistory);
        el.roomMax.value = String(DEFAULTS.roomMaxTokens);
        el.roomBudget.value = String(DEFAULTS.roomBudget);
        updatePreview();
        toastr.info('Defaults restored. Press Save to keep them.', 'Inner Selves');
    });

    el.save.addEventListener('click', () => {
        patchSettings({
            kind: el.kind.value,
            goal: el.goal.value,
            rules: el.rules.value,
            format: el.format.value,
            color: safeColor(el.color.value, DEFAULT_COLOR),
            label: el.label.value.trim() || DEFAULT_LABEL,
            autoColors: el.autoColors.checked,
            depth: Math.min(20, Math.max(0, Math.round(Number(el.depth.value) || 0))),
            pressure: el.pressure.checked,
            pressureStep: Math.min(10, Math.max(1, Math.round(Number(el.pressureStep.value) || DEFAULT_PRESSURE_STEP))),
            roomProfile: el.roomProfile.value,
            roomTail: Math.min(8, Math.max(0, Math.round(Number(el.roomTail.value) || 0))),
            roomHistory: Math.min(24, Math.max(0, Math.round(Number(el.roomHistory.value) || 0))),
            roomMaxTokens: Math.min(1000, Math.max(40, Math.round(Number(el.roomMax.value) || ROOM_DEFAULTS.roomMaxTokens))),
            roomBudget: Math.min(6000, Math.max(300, Math.round(Number(el.roomBudget.value) || ROOM_DEFAULTS.roomBudget))),
        });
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
    });
    on('CHAT_CHANGED', () => {
        if (roomPopup) {
            try {
                roomPopup.complete(POPUP_RESULT.CANCELLED);
            } catch (error) {
                console.error('[Inner Selves] Could not close the room on chat change', error);
            }
        }
        refreshInjection();
        renderReadout();
    });
    on('CHAT_LOADED', () => {
        refreshInjection();
        renderReadout();
    });
    on('GENERATION_STARTED', () => {
        refreshInjection();
    });
    on('MESSAGE_RECEIVED', messageId => onMessageReceived(messageId));

    refreshInjection();
    renderReadout();
}

jQuery(() => {
    bootstrap().catch(error => console.error('[Inner Selves] Failed to start', error));
});

export { MENU_LABEL };
