// Run with node --test tests/direct-connection.test.mjs (Node 22.7+).
import assert from 'node:assert/strict';
import test from 'node:test';
import {
    apiRoot, copyConnection, directRequest, fetchModels, saveConnection,
} from '../src/services/DirectConnection.js';

const root = 'https://example.invalid/proxy/v1';
const key = 'fictional-test-value';

function mockTavern(t, managed) {
    const requests = [];
    const context = {
        customProviders: managed ? { apiVersion: 1 } : undefined,
        getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
    };
    globalThis.SillyTavern = { getContext: () => context };
    t.after(() => { delete globalThis.SillyTavern; });
    t.mock.method(globalThis, 'fetch', async (path, options) => {
        requests.push({ path, body: JSON.parse(options.body) });
        if (path === '/api/secrets/write') return Response.json({ id: 'stored' });
        if (path === '/api/backends/chat-completions/status') {
            return Response.json({ data: [{ id: 'opus' }, 'deepseek', null, { name: 'opus' }] });
        }
        throw new Error('Unexpected path');
    });
    return requests;
}

test('normalizes API roots and rejects inline credentials and query strings', () => {
    for (const suffix of ['', '/', '/models', '/chat/completions/']) assert.equal(apiRoot(root + suffix), root);
    for (const input of ['file:///tmp/', root + '?key=test', 'https://u:p@example.invalid', root + '#key']) {
        assert.throws(() => apiRoot(input));
    }
});

test('discovery and generation share a non-active key bound to one API root', async t => {
    const calls = mockTavern(t, true);
    const saved = await saveConnection(null, root, 'Bearer ' + key, false);
    assert.equal(calls[0].path, '/api/secrets/write');
    assert.equal(calls[0].body.activate, false);
    assert.equal(calls[0].body.value, key);
    assert.ok(!JSON.stringify(saved).includes(key));
    assert.deepEqual(await fetchModels(saved), ['deepseek', 'opus']);
    const request = directRequest(structuredClone(saved));
    assert.deepEqual(request, calls[1].body);
    assert.equal(request.custom_auth.credential.id, 'stored');
    assert.equal(request.custom_auth.credential.endpoint, root);
    assert.ok(!JSON.stringify(request).includes(key));
    assert.equal(await saveConnection(saved, root, '', false), saved);
    await assert.rejects(saveConnection(saved, root + '/other', '', false));
    assert.throws(() => directRequest({ ...saved, endpoint: root + '/other' }));
    assert.equal(calls.length, 2);
});

test('legacy connections stay in memory and fail closed after reload', async t => {
    const calls = mockTavern(t, false);
    const saved = await saveConnection(null, root, key, false);
    const copy = copyConnection(saved);
    copy.model = 'other';
    assert.notEqual(saved.model, copy.model);
    assert.ok(!JSON.stringify(saved).includes(key));
    assert.throws(() => directRequest(structuredClone(saved)));
    await fetchModels(saved);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].body, directRequest(copy));
    assert.equal(JSON.parse(calls[0].body.custom_include_headers).Authorization, 'Bearer ' + key);
    copy.endpoint = root + '/other';
    assert.throws(() => directRequest(copy));
});

for (const managed of [true, false]) {
    test('keyless connections explicitly suppress ambient auth, managed=' + managed, async t => {
        const calls = mockTavern(t, managed);
        const request = directRequest(await saveConnection(null, root, '', true));
        if (managed) assert.equal(request.custom_auth.credential.mode, 'none');
        else assert.equal(JSON.parse(request.custom_include_headers).Authorization, '');
        assert.equal(calls.length, 0);
    });
}
