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
    estimateTokens,
    hasInnerMarker,
    renderInnerMarkers,
    safeColor,
    tierFor,
} from './src/inner.js';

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
    };

    root.querySelectorAll('textarea, input').forEach(input => {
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
