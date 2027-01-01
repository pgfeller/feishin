import assert from 'node:assert/strict';
import test from 'node:test';

import type { DlnaDevice } from '../../shared/dlna/soap-client.ts';

import { configureDlnaSoapClient } from '../../shared/dlna/soap-client.ts';
import { createDlnaSessions, DLNA_SESSION_TTL_MS } from './auth.ts';
import { createDlnaHandler } from './routes.ts';

const server = { id: 'configured-server', url: 'http://jellyfin.local:8096', userId: 'user-1' };
const loginBody = (credential: string, serverUrl = server.url, userId = server.userId) => ({
    credential,
    serverUrl,
    userId,
});
const request = (
    method: string,
    body?: object,
    origin = 'http://feishin.local',
    cookie?: string,
    url = 'http://feishin.local/api/dlna/session',
) =>
    new Request(url, {
        body: body ? JSON.stringify(body) : undefined,
        headers: {
            ...(body ? { 'Content-Type': 'application/json' } : {}),
            ...(origin ? { Origin: origin } : {}),
            ...(cookie ? { Cookie: cookie } : {}),
        },
        method,
    });

test('authenticates against the configured server and never returns its credential', async () => {
    let target = '';
    const handler = createDlnaHandler({
        fetchImpl: async (url, init) => {
            target = String(url);
            assert.equal(
                new Headers(init?.headers).get('authorization'),
                'MediaBrowser Client="Feishin", Device="DLNA Service", DeviceId="feishin-dlna-service", Version="1.17.0", Token="secret"',
            );
            return Response.json({ Id: 'user-1' });
        },
        resolveServer: (url, userId) => (url === server.url ? { ...server, userId } : null),
    });
    const response = await handler(request('POST', loginBody('secret')));
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.match(target, /Users\/Me$/);
    assert.deepEqual(body, { authenticated: true });
    assert.equal(JSON.stringify(body).includes('secret'), false);
    assert.match(response.headers.get('set-cookie') ?? '', /HttpOnly; SameSite=Strict/);
    assert.doesNotMatch(response.headers.get('set-cookie') ?? '', /; Secure/);
    assert.equal(response.headers.get('cache-control'), 'no-store');
});

test('rejects missing server, credential, wrong user, and malformed configured URLs', async () => {
    const handler = createDlnaHandler({
        fetchImpl: async () => Response.json({ Id: 'different-user' }),
        resolveServer: (url, userId) => (url === server.url ? { ...server, userId } : null),
    });
    assert.equal(
        (await handler(request('POST', loginBody('x', 'http://unconfigured.local')))).status,
        401,
    );
    assert.equal((await handler(request('POST', loginBody('')))).status, 401);
    const overlongCredential = await handler(request('POST', loginBody('x'.repeat(1025))));
    assert.equal(overlongCredential.status, 401);
    assert.equal((await handler(request('POST', loginBody('x')))).status, 401);
    assert.equal(
        (await handler(request('POST', loginBody('x', 'file:///etc/passwd')))).status,
        401,
    );
});

test('rejects cross-origin and malformed requests before authentication', async () => {
    let called = false;
    const handler = createDlnaHandler({
        fetchImpl: async () => {
            called = true;
            return Response.json({ Id: 'user-1' });
        },
        resolveServer: (url, userId) => (url === server.url ? { ...server, userId } : null),
    });
    assert.equal(
        (await handler(request('POST', loginBody('x'), 'http://attacker.local'))).status,
        403,
    );
    assert.equal(
        (
            await handler(
                new Request('http://feishin.local/api/dlna/session', {
                    body: '{',
                    headers: { 'Content-Type': 'application/json', Origin: 'http://feishin.local' },
                    method: 'POST',
                }),
            )
        ).status,
        400,
    );
    assert.equal(called, false);
});

test('isolates and revokes opaque sessions, and handles upstream failures', async () => {
    const handler = createDlnaHandler({
        fetchImpl: async () => Response.json({ Id: 'user-1' }),
        resolveServer: (url, userId) => (url === server.url ? { ...server, userId } : null),
    });
    const login = async () =>
        (
            await handler(
                request('POST', {
                    ...loginBody('x'),
                }),
            )
        ).headers
            .get('set-cookie')
            ?.match(/feishin_dlna_session=([A-Za-z0-9_-]{43})/)?.[1] as string;
    const first = await login();
    const second = await login();
    assert.notEqual(first, second);
    const deleted = await handler(
        request('DELETE', undefined, 'http://feishin.local', `feishin_dlna_session=${first}`),
    );
    assert.equal(deleted.status, 204);
    assert.match(deleted.headers.get('set-cookie') ?? '', /Max-Age=0/);
    assert.equal(
        (
            await handler(
                request(
                    'DELETE',
                    undefined,
                    'http://feishin.local',
                    `feishin_dlna_session=${second}`,
                ),
            )
        ).status,
        204,
    );

    const failing = createDlnaHandler({
        fetchImpl: async () => {
            throw new Error('upstream failure');
        },
        resolveServer: (url, userId) => (url === server.url ? { ...server, userId } : null),
    });
    assert.equal((await failing(request('POST', loginBody('x')))).status, 502);
});

test('marks HTTPS cookies Secure, rejects redirects and oversized auth responses', async () => {
    const redirecting = createDlnaHandler({
        fetchImpl: async () =>
            new Response(null, { headers: { Location: 'http://elsewhere/' }, status: 302 }),
        resolveServer: (url, userId) => (url === server.url ? { ...server, userId } : null),
    });
    assert.equal((await redirecting(request('POST', loginBody('x')))).status, 502);

    const timedOut = createDlnaHandler({
        fetchImpl: async () => {
            throw Object.assign(new Error('private timeout detail'), { name: 'TimeoutError' });
        },
        resolveServer: (url, userId) => (url === server.url ? { ...server, userId } : null),
    });
    const timeoutResponse = await timedOut(request('POST', loginBody('x')));
    assert.equal(timeoutResponse.status, 504);
    assert.doesNotMatch(await timeoutResponse.text(), /private timeout detail/);

    const oversized = createDlnaHandler({
        fetchImpl: async () =>
            new Response(null, { headers: { 'Content-Length': `${16 * 1024 + 1}` } }),
        resolveServer: (url, userId) => (url === server.url ? { ...server, userId } : null),
    });
    assert.equal((await oversized(request('POST', loginBody('x')))).status, 502);

    const invalidJson = createDlnaHandler({
        fetchImpl: async () => new Response('{not json'),
        resolveServer: (url, userId) => (url === server.url ? { ...server, userId } : null),
    });
    assert.equal((await invalidJson(request('POST', loginBody('x')))).status, 502);

    const secure = createDlnaHandler({
        fetchImpl: async () => Response.json({ Id: server.userId }),
        resolveServer: (url, userId) => (url === server.url ? { ...server, userId } : null),
    });
    const response = await secure(
        request(
            'POST',
            loginBody('x'),
            'https://feishin.local',
            undefined,
            'https://feishin.local/api/dlna/session',
        ),
    );
    assert.match(response.headers.get('set-cookie') ?? '', /; Secure/);
});

test('bounds concurrent auth work and live sessions with 429 responses', async () => {
    let release!: (response: Response) => void;
    let started!: () => void;
    const fetchStarted = new Promise<void>((resolve) => {
        started = resolve;
    });
    const handler = createDlnaHandler({
        fetchImpl: async () => {
            started();
            return new Promise<Response>((resolve) => {
                release = resolve;
            });
        },
        maxActiveAuth: 1,
        maxLiveSessions: 1,
        resolveServer: (url, userId) => (url === server.url ? { ...server, userId } : null),
    });
    const login = () => handler(request('POST', loginBody('x')));
    const first = login();
    await fetchStarted;
    assert.equal((await login()).status, 429);
    release(Response.json({ Id: server.userId }));
    assert.equal((await first).status, 200);
    assert.equal((await login()).status, 429);
});

test('session ownership is bound to the verified user and configured server', async () => {
    let now = 0;
    const sessions = createDlnaSessions({
        fetchImpl: async () => Response.json({ Id: server.userId }),
        now: () => now,
        resolveServer: (url, userId) => (url === server.url ? { ...server, userId } : null),
    });
    const outcome = await sessions.authenticate(server.url, server.userId, 'x');
    assert.equal(outcome.kind, 'authenticated');
    if (outcome.kind !== 'authenticated') return;
    const { session } = outcome;
    assert.equal(sessions.getForOwner(session.id, 'other-user', server.id), null);
    assert.equal(sessions.getForOwner(session.id, server.userId, 'other-server'), null);
    assert.equal(sessions.getForOwner(session.id, server.userId, server.id)?.id, session.id);
    now += DLNA_SESSION_TTL_MS;
    assert.equal(sessions.get(session.id), null);
    assert.equal(sessions.getForOwner(session.id, server.userId, server.id), null);
});

test('returns only opaque renderer IDs to authenticated sessions', async () => {
    let now = 10_000;
    const member: DlnaDevice = {
        controlUrl: 'http://192.168.1.21/private/control',
        id: 'uuid:RINCON-PRIVATE-MEMBER',
        location: 'http://192.168.1.21/private/device.xml',
        name: 'Kitchen',
        renderingControlUrl: 'http://192.168.1.21/private/rendering',
    };
    const renderer: DlnaDevice = {
        controlUrl: 'http://192.168.1.20/control',
        groupCoordinatorId: 'uuid:private-renderer-id',
        groupMembers: [
            {
                controlUrl: 'http://192.168.1.20/control',
                id: 'uuid:private-renderer-id',
                location: 'http://192.168.1.20/device.xml',
                name: 'Living Room',
                renderingControlUrl: 'http://192.168.1.20/rendering',
            },
            member,
        ],
        id: 'uuid:private-renderer-id',
        isPair: true,
        location: 'http://192.168.1.20/device.xml',
        name: 'Living Room',
        renderingControlUrl: 'http://192.168.1.20/rendering',
    };
    const handler = createDlnaHandler({
        discoverDevices: async () => [renderer, member],
        fetchImpl: async () => Response.json({ Id: server.userId }),
        now: () => now,
        resolveServer: (url, userId) => (url === server.url ? { ...server, userId } : null),
    });

    const login = await handler(request('POST', loginBody('secret')));
    const cookie = login.headers.get('set-cookie')?.split(';')[0];
    assert.ok(cookie);

    const discovery = await handler(
        request(
            'POST',
            undefined,
            'http://feishin.local',
            cookie,
            'http://feishin.local/api/dlna/devices/discover',
        ),
    );
    const body = await discovery.text();
    assert.equal(discovery.status, 200);
    assert.match(body, /Living Room/);
    assert.doesNotMatch(body, /192\.168\.1\.(20|21)|private-renderer-id|RINCON-PRIVATE/);
    const responseDevices = (
        JSON.parse(body) as {
            devices: Array<{
                groupMembers?: Array<{ id: string; isCoordinator: boolean; name: string }>;
                id: string;
                isGroupable: boolean;
                isPair: boolean;
                name: string;
            }>;
        }
    ).devices;
    const opaqueId = responseDevices[0].id;
    assert.match(opaqueId, /^[0-9a-f-]{36}$/);
    assert.equal(responseDevices[0].isGroupable, true);
    assert.equal(responseDevices[0].isPair, true);
    assert.deepEqual(responseDevices[0].groupMembers, [
        { id: opaqueId, isCoordinator: true, name: 'Living Room' },
        { id: responseDevices[1].id, isCoordinator: false, name: 'Kitchen' },
    ]);
    now += 5000;
    const rediscovery = await handler(
        request(
            'POST',
            undefined,
            'http://feishin.local',
            cookie,
            'http://feishin.local/api/dlna/devices/discover',
        ),
    );
    const rediscoveredDevices = ((await rediscovery.json()) as { devices: typeof responseDevices })
        .devices;
    assert.equal(rediscovery.status, 200);
    assert.deepEqual(
        rediscoveredDevices.map((device) => device.id),
        responseDevices.map((device) => device.id),
    );
    configureDlnaSoapClient(
        async () => ({ body: '<ok/>', status: 200 }),
        () => {},
    );
    const command = await handler(
        request(
            'POST',
            { command: 'play' },
            'http://feishin.local',
            cookie,
            `http://feishin.local/api/dlna/devices/${opaqueId}/command`,
        ),
    );
    assert.equal(command.status, 200);
    assert.deepEqual(await command.json(), { result: {} });
    assert.equal(
        (
            await handler(
                request(
                    'POST',
                    undefined,
                    'http://feishin.local',
                    undefined,
                    'http://feishin.local/api/dlna/devices/discover',
                ),
            )
        ).status,
        401,
    );
});

test('rate limits repeated backend discovery for one session', async () => {
    let discoveryCount = 0;
    const handler = createDlnaHandler({
        discoverDevices: async () => {
            discoveryCount += 1;
            return [];
        },
        fetchImpl: async () => Response.json({ Id: server.userId }),
        resolveServer: (url, userId) => (url === server.url ? { ...server, userId } : null),
    });
    const login = await handler(request('POST', loginBody('secret')));
    const cookie = login.headers.get('set-cookie')?.split(';')[0];
    assert.ok(cookie);
    const discover = () =>
        handler(
            request(
                'POST',
                undefined,
                'http://feishin.local',
                cookie,
                'http://feishin.local/api/dlna/devices/discover',
            ),
        );

    assert.equal((await discover()).status, 200);
    assert.equal((await discover()).status, 429);
    assert.equal(discoveryCount, 1);
});
