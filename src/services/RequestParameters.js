import { load, dump, CORE_SCHEMA } from '../../external/js-yaml.mjs';

// ST applies additional body parameters after building the provider request.
// Discard inherited generation controls, including common proxy spellings.
const reasoningKeys = new Set([
    'reasoning', 'reasoningeffort', 'reasoningbudget',
    'reasoningmaxtokens', 'reasoningenabled', 'includereasoning', 'showthoughts',
    'thinking', 'thinkingconfig', 'thinkinglevel', 'thinkingbudget', 'thinkingtokens',
    'enablethinking', 'includethoughts', 'budgettokens', 'effort',
]);
const requestKeys = new Set([
    'messages', 'prompt', 'model', 'stream', 'temperature', 'topp', 'maxtokens',
    'maxcompletiontokens', 'maxoutputtokens', 'customauth', 'secretid', 'customurl',
]);
const normalize = key => key.replace(/[-_]/g, '').toLowerCase();
const isMapping = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function readYaml(value, field) {
    if (typeof value !== 'string') return value;
    try {
        return load(value, { schema: CORE_SCHEMA });
    } catch {
        throw new Error('Некорректный YAML в ' + field + '.');
    }
}

function bodyMapping(value, field) {
    const parsed = readYaml(value, field);
    if (parsed == null) return {};
    const parts = Array.isArray(parsed) ? parsed : [parsed];
    if (!parts.every(isMapping)) throw new Error('В ' + field + ' нужны пары «параметр: значение».');
    return Object.fromEntries(parts.flatMap(item => Object.entries(item)));
}

function isReasoningPath(path) {
    return path.split('.').some(key => reasoningKeys.has(normalize(key)));
}

// Only visit known transport containers. User schemas, tools and arbitrary
// metadata can legitimately contain properties named "thinking" or "model".
function cleanBody(body, depth = 0) {
    if (depth > 12) throw new Error('Слишком глубокая вложенность параметров запроса.');
    const result = Object.create(null);
    for (let [key, value] of Object.entries(body)) {
        const name = normalize(key);
        if (['__proto__', 'prototype', 'constructor'].includes(key) || requestKeys.has(name)) continue;
        if (isReasoningPath(key)) continue;
        if (isMapping(value) && ['extrabody', 'generationconfig', 'outputconfig', 'google', 'anthropic', 'openai', 'provideroptions'].includes(name)) {
            value = cleanBody(value, depth + 1);
            if (!Object.keys(value).length) continue;
        }
        result[key] = value;
    }
    return result;
}

function profileParameters(profile, custom) {
    const snapshot = profile['custom-connection']?.settings;
    if (custom && snapshot) return snapshot;
    if (profile.exclude?.includes('additional-parameters')) return {};
    const saved = profile['additional-parameters'] ?? profile.additional_parameters;
    if (saved != null) {
        if (typeof saved === 'string' && !saved.trim()) return {};
        try {
            const parsed = typeof saved === 'string' ? JSON.parse(saved) : saved;
            if (isMapping(parsed)) return parsed;
        } catch { /* Never fall back to the currently open chat. */ }
        throw new Error('Проверь доп. параметры сохранённого профиля подключения.');
    }
    return custom ? profile : {};
}

function parseExclusions(value) {
    const parsed = readYaml(value, 'Exclude Body');
    const keys = isMapping(parsed) ? Object.keys(parsed) : Array.isArray(parsed) ? parsed : [parsed];
    return keys.filter(key => typeof key === 'string' && key && !isReasoningPath(key)
        && !['model', 'stream', 'messages', 'outputconfig', 'generationconfig'].includes(normalize(key)));
}

// Custom APIs do not all use the same JSON shape. Only the field name can
// come from the selected profile. The value always comes from ExtBlocks.
function customFormat(data, savedBody) {
    if (/^https?:\/\/(?:www\.)?openrouter\.ai(?:[:/]|$)/i.test(data.custom_url)) return 'reasoning.effort';
    if (savedBody.reasoning_effort == null) {
        if (savedBody.reasoning?.effort != null) return 'reasoning.effort';
        if (savedBody.output_config?.effort != null) return 'output_config.effort';
    }
    return 'reasoning_effort';
}

/** Build one isolated request. Never read or mutate the active chat settings. */
export function applyRequestParameters(data, profile, preset) {
    const source = data.chat_completion_source;
    const custom = source === 'custom';
    const saved = profileParameters(profile, custom);
    const originalBody = bodyMapping(saved.custom_include_body ?? saved.include_body, 'Include Body профиля');
    const body = cleanBody(originalBody);
    const exclude = parseExclusions(saved.custom_exclude_body ?? saved.exclude_body);
    const headers = saved.custom_include_headers ?? saved.include_headers;
    const level = preset.reasoning_effort || 'auto';
    const explicit = level !== 'auto';

    // Native Google/Claude convert ST's own labels to a budget or level.
    // For OpenAI-compatible APIs 'auto' means omitting the parameter.
    if (explicit || ['claude', 'makersuite', 'vertexai'].includes(source)) {
        data.reasoning_effort = level;
    }
    if (source === 'deepseek') {
        // The DeepSeek adapter drops effort entirely unless this switch is on.
        data.include_reasoning = true;
        if (level === 'min') data.reasoning_effort = 'minimal';
    } else if (source === 'zai' || source === 'moonshot') {
        data.include_reasoning = explicit;
    } else if (source === 'openrouter' && level === 'min') {
        data.reasoning_effort = 'minimal';
    }

    if (custom && explicit) {
        // ST only forwards top-level effort for certain Custom model IDs.
        // Also put it in the final body merge for proxy models such as Opus.
        const format = customFormat(data, originalBody);
        const effort = level === 'min' ? 'minimal' : level;
        if (format === 'reasoning.effort') {
            body.reasoning = { effort };
            delete data.reasoning_effort;
        } else if (format === 'output_config.effort') {
            body.output_config = { ...body.output_config, effort: level === 'min' ? 'low' : level };
            body.thinking = { type: 'adaptive' };
            delete data.reasoning_effort;
        } else {
            body.reasoning_effort = effort;
            if (/deepseek/i.test(data.model) || /^https?:\/\/api\.deepseek\.com(?:[:/]|$)/i.test(data.custom_url)) {
                body.thinking = { type: 'enabled' };
            }
        }
    }

    const fields = {};
    if (Object.keys(body).length) fields.include_body = dump(body, { lineWidth: -1 });
    if (exclude.length) fields.exclude_body = dump(exclude);
    if (headers) fields.include_headers = typeof headers === 'string' ? headers : dump(headers);
    if (custom) {
        for (const [name, value] of Object.entries(fields)) data['custom_' + name] = value;
    } else if (Object.keys(fields).length) {
        data.additional_parameters = fields;
    }
}
