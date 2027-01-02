// Persist only a vault reference. Older ST servers activate a key on write,
// so on those builds keep it in memory for the lifetime of this page.
const sessionKeys = new WeakMap();
const vaultKey = 'api_key_custom';

export function supportsStoredKeys() {
    return Number(SillyTavern.getContext().customProviders?.apiVersion) >= 1;
}

export function apiRoot(input) {
    try {
        const url = new URL(input.trim());
        if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || /[?#]/.test(url.href)) {
            throw new Error();
        }
        url.pathname = url.pathname.replace(/\/+$/, '').replace(/\/(?:chat\/completions|models)$/i, '');
        return url.toString().replace(/\/+$/, '');
    } catch {
        throw new Error('Укажи адрес API с http:// или https:// без логина, параметров и ключа.');
    }
}

async function post(path, data) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20000);
    try {
        const response = await fetch(path, {
            method: 'POST', headers: SillyTavern.getContext().getRequestHeaders(),
            body: JSON.stringify(data), signal: controller.signal,
        });
        if (!response.ok) throw new Error('HTTP ' + response.status);
        return await response.json();
    } finally {
        clearTimeout(timeout);
    }
}

export function isConnected(connection) {
    if (!connection?.endpoint) return false;
    if (connection.noKey === true) return true;
    if (supportsStoredKeys()) {
        return connection.vault?.endpoint === connection.endpoint && Boolean(connection.vault.id);
    }
    const binding = sessionKeys.get(connection);
    return binding?.endpoint === connection.endpoint && Boolean(binding.key);
}

export function copyConnection(source) {
    const copy = structuredClone(source);
    if (sessionKeys.has(source)) sessionKeys.set(copy, sessionKeys.get(source));
    return copy;
}

export async function saveConnection(current, address, key, noKey) {
    const endpoint = apiRoot(address);
    const same = current?.endpoint === endpoint;
    key = key.trim().replace(/^Bearer\s+/i, '').trim();
    if (!noKey && !key) {
        if (same && !current.noKey && isConnected(current)) return current;
        throw new Error('Введи ключ для этого адреса или выбери «Без ключа».');
    }

    const connection = { endpoint, noKey, model: same ? current.model : '', models: [] };
    if (noKey) return connection;
    if (/[\r\n]/.test(key)) throw new Error('Ключ должен быть в одну строку.');
    if (supportsStoredKeys()) {
        try {
            const { id } = await post('/api/secrets/write', {
                key: vaultKey, value: key, label: 'ExtBlocks · ' + new URL(endpoint).host, activate: false,
            });
            if (typeof id !== 'string' || !id) throw new Error();
            connection.vault = { endpoint, id };
        } catch {
            throw new Error('Таверна не смогла сохранить ключ. Проверь подключение и повтори попытку.');
        }
    } else {
        sessionKeys.set(connection, { endpoint, key });
    }
    return connection;
}

// Discovery and generation must use exactly the same root and credentials.
export function directRequest(connection) {
    if (!isConnected(connection)) throw new Error('Открой «Свой API» в ExtBlocks и укажи адрес и ключ для этой батарейки.');
    const endpoint = apiRoot(connection.endpoint);
    if (endpoint !== connection.endpoint) throw new Error('Сохрани адрес и ключ в ExtBlocks заново.');
    const data = { chat_completion_source: 'custom', custom_url: endpoint };
    if (supportsStoredKeys()) {
        data.custom_auth = {
            version: 1,
            auth: connection.noKey ? { mode: 'none' } : { mode: 'bearer', required: true },
            credential: connection.noKey ? { mode: 'none' } : {
                mode: 'reference', key: vaultKey, id: connection.vault.id, endpoint,
            },
        };
    } else {
        // Legacy ST merges these headers last, even for GET /models. Explicitly
        // override its default Authorization for keyless local endpoints too.
        const auth = connection.noKey ? '' : 'Bearer ' + sessionKeys.get(connection).key;
        data.custom_include_headers = JSON.stringify({ Authorization: auth });
    }
    return data;
}

export async function fetchModels(connection) {
    const data = await post('/api/backends/chat-completions/status', directRequest(connection));
    const rows = Array.isArray(data) ? data : data?.data ?? data?.models;
    if (!Array.isArray(rows) || data.error) throw new Error();
    const ids = rows.map(item => typeof item === 'string' ? item : item?.id ?? item?.name)
        .filter(id => typeof id === 'string' && id.trim()).map(id => id.trim());
    if (!ids.length) throw new Error();
    return [...new Set(ids)].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}
