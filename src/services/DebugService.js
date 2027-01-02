import { extStates } from '../core/state.js';

const API_PRESET_NAMES = ['big', 'medium', 'small'];
const MAX_BLOCKS_IN_REPORT = 1;
const MAX_HISTORY_ITEMS = 20;
const SENSITIVE_KEY_PATTERN = /authorization|cookie|password|secret|token|api[-_]?key/i;

function getContext() {
    return SillyTavern.getContext();
}

function hasValue(value) {
    return typeof value === 'string' ? value.trim().length > 0 : Boolean(value);
}

function safeUrl(value) {
    if (!hasValue(value)) {
        return '';
    }

    try {
        const url = new URL(String(value));
        const path = url.pathname && url.pathname !== '/' ? url.pathname : '';
        return `${url.origin}${path}`;
    } catch {
        return '<invalid url>';
    }
}

function getProfileMatches(profileName, profiles) {
    return profiles.filter(profile => profile.name === profileName);
}

function summarizeProfile(profile, profiles = []) {
    if (!profile) {
        return null;
    }

    return {
        name: profile.name ?? '',
        mode: profile.mode ?? '',
        api: profile.api ?? '',
        model: profile.model ?? '',
        server_url: safeUrl(profile['api-url']),
        has_server_url: hasValue(profile['api-url']),
        has_secret_id: hasValue(profile['secret-id']),
        proxy_preset: profile.proxy ?? '',
        prompt_post_processing: profile['prompt-post-processing'] ?? '',
        duplicate_name_count: getProfileMatches(profile.name, profiles).length,
        excluded_fields: Array.isArray(profile.exclude) ? profile.exclude.slice() : [],
    };
}

function summarizeApiPreset(name, preset, profiles) {
    const direct = preset?.connection_mode === 'direct';
    const matches = preset && !direct ? getProfileMatches(preset.connection_profile, profiles) : [];
    const profile = matches[0];

    return {
        name,
        exists: Boolean(preset),
        connection_mode: preset?.connection_mode,
        direct_model: direct ? preset.direct?.model : undefined,
        connection_profile_name: direct ? '' : preset?.connection_profile ?? '',
        connection_profile_found: Boolean(profile),
        duplicate_connection_profile_names: matches.length,
        stream: Boolean(preset?.stream),
        temperature: preset?.temperature,
        top_p: preset?.top_p,
        max_tokens: preset?.max_tokens,
        reasoning_effort: preset?.reasoning_effort,
        confirmation_jb: Boolean(preset?.confirmation_jb),
        profile: summarizeProfile(profile, profiles),
    };
}

function summarizeBlock(block, scope) {
    return {
        scope,
        name: block.name ?? '',
        type: block.block_type ?? 'generated',
        api_preset: block.api_preset ?? 'big',
        disabled: Boolean(block.disabled),
        user_message: Boolean(block.user_message),
        char_message: Boolean(block.char_message),
        background: Boolean(block.background),
        generation_pause: Boolean(block.generation_pause),
        has_keyword: hasValue(block.keyword),
        period: block.period,
        hide_display: Boolean(block.hide_display),
        inject_block: Boolean(block.inject_block),
        context_items: Array.isArray(block.context) ? block.context.length : 0,
    };
}

function getBlocksForReport() {
    const context = getContext();
    const settings = context.extensionSettings?.ExtBlocks;
    const activeSet = settings?.sets?.[settings.active_set_idx];
    const globalBlocks = Array.isArray(activeSet?.global_blocks) ? activeSet.global_blocks : [];
    const character = context.characterId !== undefined ? context.characters?.[context.characterId] : null;
    const scopedBlocks = Array.isArray(character?.data?.extensions?.ExtBlocks) ? character.data.extensions.ExtBlocks : [];

    return [
        ...globalBlocks.map(block => summarizeBlock(block, 'global')),
        ...scopedBlocks.map(block => summarizeBlock(block, 'scoped')),
    ];
}

function summarizePayloadKeys(payload) {
    return Object.keys(payload)
        .filter(key => key !== 'messages')
        .map(key => SENSITIVE_KEY_PATTERN.test(key) ? `${key}:present` : key)
        .sort();
}

function normalizeError(error) {
    if (!error) {
        return '';
    }

    if (typeof error === 'string') {
        return redactSensitiveText(error);
    }

    if (error instanceof Error) {
        return redactSensitiveText(error.message);
    }

    if (typeof error.message === 'string') {
        return redactSensitiveText(error.message);
    }

    try {
        return redactSensitiveText(JSON.stringify(error));
    } catch {
        return redactSensitiveText(String(error));
    }
}

function redactSensitiveText(text) {
    return String(text)
        .replace(/(Authorization\s*:\s*Bearer\s+)[^\s"',}]+/gi, '$1<redacted>')
        .replace(/(Bearer\s+)[^\s"',}]+/gi, '$1<redacted>')
        .replace(/((?:api[-_]?key|password|token|secret)\s*[:=]\s*)[^\s"',}]+/gi, '$1<redacted>')
        .replace(/\b(sk-[A-Za-z0-9_-]{8,}|AIza[A-Za-z0-9_-]{20,}|xai-[A-Za-z0-9_-]{8,}|gsk_[A-Za-z0-9_-]{8,}|hf_[A-Za-z0-9_-]{8,}|pplx-[A-Za-z0-9_-]{8,})\b/g, '<redacted>');
}

function getDuplicateProfileNames(profiles) {
    const counts = profiles.reduce((acc, profile) => {
        acc[profile.name] = (acc[profile.name] || 0) + 1;
        return acc;
    }, {});

    return Object.entries(counts)
        .filter(([, count]) => count > 1)
        .map(([name, count]) => ({ name, count }));
}

function pushHistory(history, item) {
    history.push(item);

    if (history.length > MAX_HISTORY_ITEMS) {
        history.splice(0, history.length - MAX_HISTORY_ITEMS);
    }
}

function getRuntimeStore() {
    const context = getContext();
    const extSettings = context.extensionSettings?.ExtBlocks;

    if (!extSettings) {
        return null;
    }

    if (!extSettings.debug_runtime || typeof extSettings.debug_runtime !== 'object') {
        extSettings.debug_runtime = {};
    }

    return extSettings.debug_runtime;
}

function saveRuntimeStore() {
    const context = getContext();
    if (typeof context.saveSettingsDebounced === 'function') {
        context.saveSettingsDebounced();
    }
}

function getRuntimeValue(store, key, fallback) {
    return store && Object.hasOwn(store, key) ? store[key] : fallback;
}

export const DebugService = {
    lastAction: null,
    lastRequest: null,
    lastResponse: null,
    lastError: null,
    recentActions: [],
    recentRequests: [],
    recentResponses: [],
    recentErrors: [],
    requestCounter: 0,
    currentRequestId: null,

    persistRuntime() {
        const store = getRuntimeStore();

        if (!store) {
            return;
        }

        store.lastAction = this.lastAction;
        store.lastRequest = this.lastRequest;
        store.lastResponse = this.lastResponse;
        store.lastError = this.lastError;
        store.recentActions = this.recentActions;
        store.recentRequests = this.recentRequests;
        store.recentResponses = this.recentResponses;
        store.recentErrors = this.recentErrors;
        saveRuntimeStore();
    },

    recordAction(action, details = {}) {
        this.lastAction = {
            time: new Date().toISOString(),
            action,
            ...details,
        };
        pushHistory(this.recentActions, this.lastAction);
        this.persistRuntime();
    },

    recordRequest({ apiPresetName, preset, connectionProfile, ccSource, generateData }) {
        const context = getContext();
        const profiles = context.extensionSettings?.connectionManager?.profiles ?? [];
        const direct = preset?.connection_mode === 'direct';
        const requestedProfileName = direct ? '' : preset?.connection_profile ?? '';
        const profileMatches = getProfileMatches(requestedProfileName, profiles);
        const requestSecretId = generateData.secret_id;
        const profileSecretId = connectionProfile?.['secret-id'];
        const requestId = `${Date.now()}-${++this.requestCounter}`;

        this.currentRequestId = requestId;
        this.lastRequest = {
            time: new Date().toISOString(),
            api_preset_name: apiPresetName || context.extensionSettings?.ExtBlocks?.active_api_preset || '',
            connection_mode: preset?.connection_mode,
            preset_connection_profile_name: requestedProfileName,
            preset_connection_profile_found: profileMatches.length > 0,
            preset_connection_profile_duplicate_count: profileMatches.length,
            resolved_profile_name: connectionProfile?.name ?? '',
            resolved_profile_matches_preset: direct ? undefined : connectionProfile?.name === requestedProfileName,
            source: ccSource,
            model: generateData.model,
            stream: Boolean(generateData.stream),
            reasoning_effort: preset.reasoning_effort ?? 'auto',
            include_reasoning: generateData.include_reasoning,
            max_tokens: generateData.max_tokens,
            temperature: generateData.temperature,
            custom_url: direct ? undefined : safeUrl(generateData.custom_url),
            has_custom_url: hasValue(generateData.custom_url),
            has_secret_id: hasValue(requestSecretId) || hasValue(generateData.custom_auth?.credential?.id),
            secret_id_matches_profile: hasValue(requestSecretId) && hasValue(profileSecretId) && requestSecretId === profileSecretId,
            has_custom_include_headers: hasValue(generateData.custom_include_headers),
            has_custom_include_body: hasValue(generateData.custom_include_body),
            has_custom_exclude_body: hasValue(generateData.custom_exclude_body),
            has_reverse_proxy: hasValue(generateData.reverse_proxy),
            message_count: Array.isArray(generateData.messages) ? generateData.messages.length : 0,
            message_roles: Array.isArray(generateData.messages) ? generateData.messages.map(message => message.role) : [],
            payload_keys: summarizePayloadKeys(generateData),
        };
        pushHistory(this.recentRequests, this.lastRequest);
        this.lastResponse = null;
        this.lastError = null;
        this.persistRuntime();
        return requestId;
    },

    recordResponse(response, requestId = this.currentRequestId) {
        if (requestId !== this.currentRequestId) {
            return;
        }

        this.lastResponse = {
            time: new Date().toISOString(),
            ok: Boolean(response.ok),
            status: response.status,
            status_text: response.statusText,
        };
        pushHistory(this.recentResponses, this.lastResponse);
        this.persistRuntime();
    },

    recordError(error, details = {}, requestId = this.currentRequestId) {
        if (requestId !== this.currentRequestId) {
            return;
        }

        this.lastError = {
            time: new Date().toISOString(),
            message: normalizeError(error),
            ...details,
        };
        pushHistory(this.recentErrors, this.lastError);
        this.persistRuntime();
    },

    clearRuntimeHistory() {
        this.lastAction = null;
        this.lastRequest = null;
        this.lastResponse = null;
        this.lastError = null;
        this.recentActions = [];
        this.recentRequests = [];
        this.recentResponses = [];
        this.recentErrors = [];
        this.currentRequestId = null;
        this.persistRuntime();
    },

    buildReportObject() {
        const context = getContext();
        const extensionSettings = context.extensionSettings ?? {};
        const extSettings = extensionSettings.ExtBlocks ?? {};
        const profiles = extensionSettings.connectionManager?.profiles ?? [];
        const selectedProfileId = extensionSettings.connectionManager?.selectedProfile;
        const selectedProfile = profiles.find(profile => profile.id === selectedProfileId);
        const blocks = getBlocksForReport();
        const runtimeStore = getRuntimeStore();

        return {
            report: 'ExtBlocks Debug Report',
            generated_at: new Date().toISOString(),
            safety: 'No prompt text, message text, API keys, secret IDs, authorization headers, cookies, or passwords are included.',
            extblocks: {
                enabled: Boolean(extSettings.extblocks_is_enabled),
                active_set: extSettings.active_set ?? '',
                active_set_index: extSettings.active_set_idx,
                sets_count: Array.isArray(extSettings.sets) ? extSettings.sets.length : 0,
                active_api_preset: extSettings.active_api_preset ?? '',
                pause_counter: extStates.pauseCounter,
                generation_paused: Boolean(extStates.generationPaused),
            },
            connection_manager: {
                profiles_count: profiles.length,
                duplicate_profile_names: getDuplicateProfileNames(profiles),
                globally_selected_profile: summarizeProfile(selectedProfile, profiles),
            },
            api_presets: API_PRESET_NAMES.map(name => summarizeApiPreset(name, extSettings.api_presets?.[name], profiles)),
            blocks: {
                total: blocks.length,
                shown: Math.min(blocks.length, MAX_BLOCKS_IN_REPORT),
                items: blocks.slice(-MAX_BLOCKS_IN_REPORT),
            },
            last_action: getRuntimeValue(runtimeStore, 'lastAction', this.lastAction),
            last_request: getRuntimeValue(runtimeStore, 'lastRequest', this.lastRequest),
            last_response: getRuntimeValue(runtimeStore, 'lastResponse', this.lastResponse),
            last_error: getRuntimeValue(runtimeStore, 'lastError', this.lastError),
            recent_actions: getRuntimeValue(runtimeStore, 'recentActions', this.recentActions),
            recent_requests: getRuntimeValue(runtimeStore, 'recentRequests', this.recentRequests),
            recent_responses: getRuntimeValue(runtimeStore, 'recentResponses', this.recentResponses),
            recent_errors: getRuntimeValue(runtimeStore, 'recentErrors', this.recentErrors),
        };
    },

    buildReportText() {
        return JSON.stringify(this.buildReportObject(), null, 2);
    },

    async copyDebugReport() {
        const report = this.buildReportText();
        await this.copyToClipboard(report);
        return report;
    },

    async copyToClipboard(text) {
        if (navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(text);
            return;
        }

        const textarea = document.createElement('textarea');
        textarea.value = text;
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        const copied = document.execCommand('copy');
        textarea.remove();

        if (!copied) {
            throw new Error('Clipboard copy failed.');
        }
    },
};