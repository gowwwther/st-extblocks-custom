import { extStates } from '../core/state.js';
import { DebugService } from '../services/DebugService.js';
import { copyConnection, fetchModels, isConnected, saveConnection, supportsStoredKeys } from '../services/DirectConnection.js';

const { saveSettingsDebounced } = SillyTavern.getContext();
const loading = new WeakSet();
const notices = new WeakMap();

function hostLabel(endpoint) {
    try {
        return ' · ' + new URL(endpoint).host;
    } catch {
        return '';
    }
}

// The quick panel temporarily detaches this same settings panel from document.
let panel;
const field = name => panel.querySelector('#ExtBlocks-' + name);

function commit() {
    DebugService.clearRuntimeHistory();
    saveSettingsDebounced();
}

function renderModels() {
    const { model, models = [] } = extStates.api_preset.direct ?? {};
    const select = field('model');
    const query = field('model-search').value.trim().toLowerCase();
    const ids = model && !models.includes(model) ? [model, ...models] : models;
    const matches = query ? ids.filter(id => id.toLowerCase().includes(query)) : ids;
    const label = query ? 'Найдено моделей: ' + matches.length : 'Выбери модель';
    const placeholder = new Option(label, '');
    placeholder.disabled = true;
    select.replaceChildren(placeholder, ...matches.map(id => new Option(id, id)));
    select.value = matches.includes(model) ? model : '';
    select.title = model || label;
    select.disabled = !matches.length || loading.has(extStates.api_preset);
    field('use-id').disabled = !query || loading.has(extStates.api_preset);
}

function search(open) {
    field('search-row').hidden = !open;
    field('find').setAttribute('aria-expanded', String(open));
    field('model-search').value = '';
    renderModels();
}

function chooseModel(id) {
    const preset = extStates.api_preset;
    if (!id || !isConnected(preset.direct) || loading.has(preset)) return;
    preset.direct.model = id;
    notices.delete(preset);
    commit();
    field('connection-status').textContent = '';
    search(false);
}

function renderReuse(preset) {
    const container = field('reuse');
    container.replaceChildren();
    for (const [name, other] of Object.entries(extStates.ExtBlocks_settings.api_presets)) {
        if (other === preset || !isConnected(other.direct)) continue;
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'menu_button';
        button.textContent = 'Взять из ' + name[0].toUpperCase() + name.slice(1);
        button.title = other.direct.endpoint + ' · ' + (other.direct.model || 'без модели');
        button.disabled = loading.has(preset);
        button.onclick = () => {
            preset.direct = copyConnection(other.direct);
            notices.delete(preset);
            commit();
            ConnectionUI.render();
        };
        container.append(button);
    }
}

async function connect(refreshOnly = false) {
    const preset = extStates.api_preset;
    if (loading.has(preset)) return;
    const show = () => {
        if (preset === extStates.api_preset && preset.connection_mode === 'direct') ConnectionUI.render();
    };
    const address = field('endpoint').value;
    const noKey = field('no-key').checked;
    const key = field('key').value;
    field('key').value = '';
    let invalid = false;
    loading.add(preset);
    notices.set(preset, 'Загружаю модели…');
    show();
    try {
        if (!refreshOnly) {
            preset.direct = await saveConnection(preset.direct, address, key, noKey);
            commit();
        }
        const connection = preset.direct;
        try {
            const models = await fetchModels(connection);
            connection.models = models;
            notices.set(preset, models.includes(connection.model) ? '' : connection.model
                ? 'Текущей модели нет в списке. Проверь ID или выбери другую.'
                : 'Загружено моделей: ' + models.length + '. Выбери нужную в списке.');
            saveSettingsDebounced();
        } catch (error) {
            const reason = /^HTTP \d{3}$/.test(error.message) ? ' (' + error.message + ')' : '';
            notices.set(preset, 'Не удалось загрузить модели' + reason + '. Проверь адрес и ключ или укажи ID вручную.');
        }
    } catch (error) {
        invalid = true;
        notices.set(preset, error.message);
    } finally {
        loading.delete(preset);
        show();
        if (invalid && preset === extStates.api_preset && preset.connection_mode === 'direct') {
            field('credentials').open = true;
            field('endpoint').value = address;
            field('no-key').checked = noKey;
            field('key').disabled = noKey;
            field('key').placeholder = 'Вставь ключ для этого адреса';
        }
    }
}

export const ConnectionUI = {
    render() {
        panel ??= document.getElementById('ExtBlocks-connection');
        if (!panel) return;
        const preset = extStates.api_preset;
        const direct = preset.connection_mode === 'direct';
        const config = preset.direct;
        const ready = isConnected(config);
        const busy = loading.has(preset);
        for (const button of panel.querySelectorAll('[data-mode]')) {
            button.setAttribute('aria-pressed', String(button.dataset.mode === preset.connection_mode));
        }
        field('profile').hidden = direct;
        field('direct').hidden = !direct;
        field('key').value = '';
        if (!direct) return;

        field('endpoint').value = config?.endpoint ?? '';
        field('host').textContent = config?.endpoint ? hostLabel(config.endpoint) : '';
        field('no-key').checked = Boolean(config?.noKey);
        field('key').disabled = busy || field('no-key').checked;
        field('key').placeholder = ready && !config.noKey ? 'Ключ уже задан · введи новый для замены' : 'Вставь ключ';
        field('key-info').textContent = supportsStoredKeys()
            ? 'Ключ сохраняется в хранилище SillyTavern отдельно от активного чата.'
            : 'Эта версия ST держит ключ только до перезагрузки страницы. Потом его нужно ввести снова.';
        field('credentials').open = !ready;
        for (const name of ['endpoint', 'no-key', 'connect', 'refresh-models', 'find']) field(name).disabled = busy;
        field('model-row').hidden = !ready;
        field('connection-status').textContent = notices.get(preset) ?? '';
        renderReuse(preset);
        search(ready && !busy && !config.models?.length);
    },

    bind() {
        for (const button of panel.querySelectorAll('[data-mode]')) {
            button.onclick = () => {
                const preset = extStates.api_preset;
                if (preset.connection_mode === button.dataset.mode) return;
                preset.connection_mode = button.dataset.mode;
                commit();
                this.render();
            };
        }
        field('endpoint').oninput = () => {
            field('key').value = '';
            field('key').placeholder = 'Вставь ключ для этого адреса';
            field('no-key').checked = false;
            field('key').disabled = false;
        };
        field('no-key').onchange = () => {
            field('key').value = '';
            field('key').disabled = field('no-key').checked;
        };
        field('connect').onclick = () => connect();
        field('refresh-models').onclick = () => connect(true);
        field('model').onchange = event => chooseModel(event.target.value);
        field('find').onclick = () => {
            search(field('search-row').hidden);
            if (!field('search-row').hidden) field('model-search').focus();
        };
        field('model-search').oninput = renderModels;
        field('use-id').onclick = () => chooseModel(field('model-search').value.trim());
        field('model-search').onkeydown = event => {
            if (event.key === 'Enter') {
                event.preventDefault();
                field('use-id').click();
            }
        };
    },
};
