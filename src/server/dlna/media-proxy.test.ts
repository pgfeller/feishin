import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import type { DlnaSession } from './auth.ts';

import { createDlnaMediaProxy } from './media-proxy.ts';

const session: DlnaSession = {
    credential: 'secret',
    expiresAt: Date.now() + 60_000,
    id: 'opaque-session',
    serverId: 'configured-server',
    serverUrl: 'http://jellyfin.local:8096',
    userId: 'user-1',
};

const mediaUrl = (proxy: ReturnType<typeof createDlnaMediaProxy>) =>
    proxy.createUrl(session, 'http://jellyfin.local:8096/Audio/item/stream');

test('proxies only tokenized configured-server media and preserves byte ranges', async () => {
    let target = '';
    let range = '';
    let authorization = '';
    const proxy = createDlnaMediaProxy({
        baseUrl: 'http://192.168.1.5:9192/',
        fetchImpl: async (url, init) => {
            target = String(url);
            range = new Headers(init?.headers).get('range') ?? '';
            authorization = new Headers(init?.headers).get('authorization') ?? '';
            return new Response('audio bytes', {
                headers: {
                    'Accept-Ranges': 'bytes',
                    'Content-Length': '4',
                    'Content-Range': 'bytes 4-7/12',
                    'Content-Type': 'audio/mpeg',
                },
                status: 206,
            });
        },
    });
    const tokenUrl = mediaUrl(proxy);
    assert.match(tokenUrl, /^http:\/\/192\.168\.1\.5:9192\/media\/[A-Za-z0-9_-]{43}$/);
    assert.doesNotMatch(tokenUrl, /jellyfin|secret/);

    const response = await proxy.handle(new Request(tokenUrl, { headers: { Range: 'bytes=4-7' } }));
    assert.equal(response.status, 206);
    assert.equal(await response.text(), 'audio bytes');
    assert.equal(target, 'http://jellyfin.local:8096/Audio/item/stream');
    assert.equal(range, 'bytes=4-7');
    assert.match(authorization, /Token="secret"/);
    assert.equal(response.headers.get('content-range'), 'bytes 4-7/12');
    assert.equal(response.headers.get('cache-control'), 'no-store');
});

test('rejects arbitrary source URLs, invalid methods, expired tokens, and revoked sessions', async () => {
    let now = 0;
    let fetchCount = 0;
    const isolatedSession = { ...session, expiresAt: 60_000, id: 'other-session' };
    const proxy = createDlnaMediaProxy({
        baseUrl: 'http://192.168.1.5:9192',
        fetchImpl: async () => {
            fetchCount += 1;
            return new Response('ok');
        },
        now: () => now,
    });
    assert.throws(() => proxy.createUrl(session, 'http://127.0.0.1/admin'));

    const revokedUrl = mediaUrl(proxy);
    const isolatedUrl = proxy.createUrl(isolatedSession, 'http://jellyfin.local:8096/audio/other');
    proxy.revokeSession(session.id);
    assert.equal((await proxy.handle(new Request(revokedUrl))).status, 404);
    const isolatedResponse = await proxy.handle(new Request(isolatedUrl));
    assert.equal(isolatedResponse.status, 200);
    assert.equal(await isolatedResponse.text(), 'ok');
    assert.equal(fetchCount, 1);

    const expiringSession = { ...session, expiresAt: 100 };
    const expiringUrl = proxy.createUrl(expiringSession, 'http://jellyfin.local:8096/audio');
    now = 100;
    assert.equal((await proxy.handle(new Request(expiringUrl))).status, 404);
    assert.equal((await proxy.handle(new Request(mediaUrl(proxy), { method: 'PUT' }))).status, 405);
});

test('proxies HEAD without returning an audio body', async () => {
    let method = '';
    const proxy = createDlnaMediaProxy({
        baseUrl: 'http://192.168.1.5:9192',
        fetchImpl: async (_url, init) => {
            method = init?.method ?? '';
            return new Response(null, {
                headers: { 'Content-Length': '123', 'Content-Type': 'audio/mpeg' },
            });
        },
    });
    const response = await proxy.handle(new Request(mediaUrl(proxy), { method: 'HEAD' }));
    assert.equal(response.status, 200);
    assert.equal(method, 'HEAD');
    assert.equal(response.body, null);
    assert.equal(response.headers.get('content-length'), '123');
});

test('serves session-bound transformed files with byte ranges and removes them on revoke', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dlna-relay-'));
    const filePath = join(directory, 'audio.mp3');
    await writeFile(filePath, 'abcdefghij');
    try {
        const proxy = createDlnaMediaProxy({ baseUrl: 'http://192.168.1.5:9192' });
        const fileUrl = proxy.createFileUrl(session, filePath);
        assert.equal(proxy.isIssuedUrl(session, fileUrl), true);
        assert.equal(proxy.isIssuedUrl({ ...session, id: 'another-session' }, fileUrl), false);

        const response = await proxy.handle(
            new Request(fileUrl, { headers: { Range: 'bytes=2-5' } }),
        );
        assert.equal(response.status, 206);
        assert.equal(response.headers.get('content-range'), 'bytes 2-5/10');
        assert.equal(await response.text(), 'cdef');

        const head = await proxy.handle(new Request(fileUrl, { method: 'HEAD' }));
        assert.equal(head.status, 200);
        assert.equal(head.headers.get('content-length'), '10');
        proxy.revokeSession(session.id);
        await new Promise((resolve) => setImmediate(resolve));
        await assert.rejects(readFile(filePath));
    } finally {
        await rm(directory, { force: true, recursive: true });
    }
});

test('revokes active streams and caps per-session concurrency', async () => {
    let activeSignal: AbortSignal | undefined;
    const proxy = createDlnaMediaProxy({
        baseUrl: 'http://192.168.1.5:9192',
        fetchImpl: async (_url, init) => {
            activeSignal = init?.signal ?? undefined;
            return new Response('ok');
        },
    });
    const tokenUrl = mediaUrl(proxy);
    const activeResponse = await proxy.handle(new Request(tokenUrl));
    assert.ok(activeSignal);
    proxy.revokeSession(session.id);
    assert.equal(activeSignal.aborted, true);
    await activeResponse.body?.cancel();

    const otherProxy = createDlnaMediaProxy({
        baseUrl: 'http://192.168.1.5:9192',
        fetchImpl: async () => new Response('ok'),
    });
    const concurrentUrl = mediaUrl(otherProxy);
    const activeResponses = await Promise.all(
        Array.from({ length: 8 }, () => otherProxy.handle(new Request(concurrentUrl))),
    );
    assert.ok(activeResponses.every((response) => response.status === 200));
    assert.equal((await otherProxy.handle(new Request(concurrentUrl))).status, 429);
    await Promise.all(activeResponses.map((response) => response.body?.cancel()));
});

test('does not follow redirects to unconfigured origins', async () => {
    let requests = 0;
    let reportedError = false;
    const proxy = createDlnaMediaProxy({
        baseUrl: 'http://192.168.1.5:9192',
        fetchImpl: async () => {
            requests += 1;
            return new Response(null, {
                headers: { Location: 'http://127.0.0.1/admin' },
                status: 302,
            });
        },
        onError: () => {
            reportedError = true;
        },
    });
    const response = await proxy.handle(new Request(mediaUrl(proxy)));
    assert.equal(response.status, 502);
    assert.equal(requests, 1);
    assert.equal(reportedError, true);
});

test('requires a clean renderer-reachable base URL', () => {
    assert.throws(() => createDlnaMediaProxy({ baseUrl: 'http://user:pass@host:9192' }));
    assert.throws(() => createDlnaMediaProxy({ baseUrl: 'http://host:9192?token=secret' }));
    assert.throws(() => createDlnaMediaProxy({ baseUrl: 'https://host:9192' }));
});
