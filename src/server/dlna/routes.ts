import { randomUUID } from 'node:crypto';

import type { DlnaDevice } from '../../shared/dlna/soap-client.ts';
import type { DlnaServer } from './auth.ts';
import type { DlnaMediaUrlProvider } from './media-proxy.ts';
import type { DlnaSpeedUrlProvider } from './speed-transcoder.ts';

import { createDlnaSessions } from './auth.ts';
import { DLNA_SESSION_TTL_MS, MAX_ACTIVE_DLNA_AUTH, MAX_LIVE_DLNA_SESSIONS } from './auth.ts';
import { DlnaCommandError, executeDlnaCommand } from './commands.ts';
import { discoverDlnaDevices } from './discovery.ts';

const SESSION_COOKIE = 'feishin_dlna_session';
const cookieValue = (request: Request) =>
    new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=([A-Za-z0-9_-]{43})(?:;|$)`).exec(
        request.headers.get('cookie') ?? '',
    )?.[1];
const sessionCookie = (sessionId: string, secure: boolean) =>
    `${SESSION_COOKIE}=${sessionId}; Path=/api/dlna; HttpOnly; SameSite=Strict; Max-Age=${Math.floor(DLNA_SESSION_TTL_MS / 1000)}${secure ? '; Secure' : ''}`;
const clearedSessionCookie = (secure: boolean) =>
    `${SESSION_COOKIE}=; Path=/api/dlna; HttpOnly; SameSite=Strict; Max-Age=0${secure ? '; Secure' : ''}`;

const json = (body: object, status = 200) =>
    new Response(JSON.stringify(body), {
        headers: { 'Cache-Control': 'no-store', 'Content-Type': 'application/json' },
        status,
    });

const readJsonBody = async (
    request: Request,
    maxBytes: number,
): Promise<{ body: unknown; ok: true } | { error: string; ok: false; status: number }> => {
    if (Number(request.headers.get('content-length') ?? 0) > maxBytes) {
        return { error: 'Payload too large', ok: false, status: 413 };
    }
    try {
        const reader = request.body?.getReader();
        if (!reader) return { error: 'Invalid request', ok: false, status: 400 };
        const decoder = new TextDecoder();
        let text = '';
        let size = 0;
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > maxBytes) {
                await reader.cancel();
                return { error: 'Payload too large', ok: false, status: 413 };
            }
            text += decoder.decode(value, { stream: true });
        }
        return { body: JSON.parse(text + decoder.decode()), ok: true };
    } catch {
        return { error: 'Invalid request', ok: false, status: 400 };
    }
};

export const createDlnaHandler = ({
    discoverDevices = discoverDlnaDevices,
    fetchImpl,
    maxActiveAuth = MAX_ACTIVE_DLNA_AUTH,
    maxLiveSessions = MAX_LIVE_DLNA_SESSIONS,
    mediaUrlProvider,
    now = Date.now,
    resolveServer,
    speedUrlProvider,
}: {
    discoverDevices?: () => Promise<DlnaDevice[]>;
    fetchImpl?: typeof fetch;
    maxActiveAuth?: number;
    maxLiveSessions?: number;
    mediaUrlProvider?: DlnaMediaUrlProvider;
    now?: () => number;
    resolveServer: (url: string, userId: string) => DlnaServer | null;
    speedUrlProvider?: DlnaSpeedUrlProvider;
}) => {
    const sessions = createDlnaSessions({
        fetchImpl,
        maxActiveAuth,
        maxLiveSessions,
        now,
        resolveServer,
    });
    const devicesBySession = new Map<string, Map<string, DlnaDevice>>();
    const lastDiscoveryBySession = new Map<string, number>();
    let activeDiscoveries = 0;
    let activeCommands = 0;

    return async (request: Request): Promise<Response> => {
        const url = new URL(request.url);
        const commandMatch = /^\/api\/dlna\/devices\/([0-9a-f-]{36})\/command$/.exec(url.pathname);
        const isSession = url.pathname === '/api/dlna/session';
        const isDiscovery = url.pathname === '/api/dlna/devices/discover';
        if (!isSession && !isDiscovery && !commandMatch) {
            return json({ error: 'Not found' }, 404);
        }
        if (request.method !== 'POST' && request.method !== 'DELETE') {
            return json({ error: 'Method not allowed' }, 405);
        }
        if (request.headers.get('origin') !== url.origin) return json({ error: 'Forbidden' }, 403);

        if (url.pathname === '/api/dlna/session' && request.method === 'POST') {
            const parsed = await readJsonBody(request, 4096);
            if (!parsed.ok) return json({ error: parsed.error }, parsed.status);
            const { body } = parsed;
            if (
                !body ||
                typeof body !== 'object' ||
                typeof (body as Record<string, unknown>).serverUrl !== 'string' ||
                typeof (body as Record<string, unknown>).userId !== 'string' ||
                typeof (body as Record<string, unknown>).credential !== 'string'
            ) {
                return json({ error: 'Invalid request' }, 400);
            }
            const { credential, serverUrl, userId } = body as {
                credential: string;
                serverUrl: string;
                userId: string;
            };
            const outcome = await sessions.authenticate(serverUrl, userId, credential);
            if (outcome.kind === 'authenticated') {
                return new Response(JSON.stringify({ authenticated: true }), {
                    headers: {
                        'Cache-Control': 'no-store',
                        'Content-Type': 'application/json',
                        'Set-Cookie': sessionCookie(outcome.session.id, url.protocol === 'https:'),
                    },
                });
            }
            if (outcome.kind === 'rate_limited') return json({ error: 'Too many requests' }, 429);
            if (outcome.kind === 'timeout')
                return json({ error: 'Authentication service timed out' }, 504);
            if (outcome.kind === 'upstream_error')
                return json({ error: 'Authentication service unavailable' }, 502);
            return json({ error: 'Authentication failed' }, 401);
        }

        const sessionId = cookieValue(request);
        if (url.pathname === '/api/dlna/session' && request.method === 'DELETE') {
            if (sessionId) {
                sessions.revoke(sessionId);
                speedUrlProvider?.revokeSession(sessionId);
                mediaUrlProvider?.revokeSession(sessionId);
                devicesBySession.delete(sessionId);
                lastDiscoveryBySession.delete(sessionId);
            }
            return new Response(null, {
                headers: {
                    'Cache-Control': 'no-store',
                    'Set-Cookie': clearedSessionCookie(url.protocol === 'https:'),
                },
                status: 204,
            });
        }

        if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
        const session = sessionId ? sessions.get(sessionId) : null;
        if (!session) return json({ error: 'Authentication required' }, 401);
        for (const id of devicesBySession.keys()) {
            if (!sessions.get(id)) {
                devicesBySession.delete(id);
                lastDiscoveryBySession.delete(id);
            }
        }

        if (commandMatch) {
            if (activeCommands >= 16) return json({ error: 'Too many requests' }, 429);
            activeCommands += 1;
            try {
                const parsed = await readJsonBody(request, 16 * 1024);
                if (!parsed.ok) return json({ error: parsed.error }, parsed.status);
                const device = devicesBySession.get(session.id)?.get(commandMatch[1]);
                if (!device) return json({ error: 'Renderer not found' }, 404);
                try {
                    return json({
                        result: await executeDlnaCommand(
                            device,
                            session.serverUrl,
                            parsed.body,
                            devicesBySession.get(session.id) ?? new Map(),
                            {
                                ...(speedUrlProvider
                                    ? {
                                          cancelSpeed: () =>
                                              speedUrlProvider.cancelSession(session.id),
                                      }
                                    : {}),
                                ...(speedUrlProvider
                                    ? {
                                          createSpeedUrl: (
                                              sourceUrl: string,
                                              speed: number,
                                              preservePitch: boolean,
                                          ) =>
                                              speedUrlProvider.createUrl(
                                                  session,
                                                  sourceUrl,
                                                  speed,
                                                  preservePitch,
                                              ),
                                      }
                                    : {}),
                                ...(mediaUrlProvider
                                    ? {
                                          createMediaUrl: (sourceUrl: string) =>
                                              mediaUrlProvider.createUrl(session, sourceUrl),
                                      }
                                    : {}),
                            },
                        ),
                    });
                } catch (error) {
                    if (error instanceof DlnaCommandError) {
                        return json(
                            { error: error.message },
                            error.kind === 'unsupported' ? 501 : 400,
                        );
                    }
                    return json({ error: 'Renderer command failed' }, 502);
                }
            } finally {
                activeCommands -= 1;
            }
        }

        const reader = request.body?.getReader();
        if (reader) {
            const firstChunk = await reader.read();
            if (!firstChunk.done) {
                await reader.cancel();
                return json({ error: 'Invalid request' }, 400);
            }
        }
        const currentTime = now();
        if (
            activeDiscoveries >= 2 ||
            currentTime - (lastDiscoveryBySession.get(session.id) ?? 0) < 5000
        ) {
            return json({ error: 'Discovery rate limited' }, 429);
        }
        lastDiscoveryBySession.set(session.id, currentTime);

        activeDiscoveries += 1;
        let discovered: DlnaDevice[];
        try {
            discovered = await discoverDevices();
        } finally {
            activeDiscoveries -= 1;
        }
        const devices = new Map<string, DlnaDevice>();
        const visibleDevices = discovered.slice(0, 128);
        const existingIds = new Map(
            [...(devicesBySession.get(session.id) ?? [])].map(([opaqueId, device]) => [
                device.id,
                opaqueId,
            ]),
        );
        const opaqueIds = new Map(
            visibleDevices.map((device) => [device.id, existingIds.get(device.id) ?? randomUUID()]),
        );
        const responseDevices = visibleDevices.map((device) => {
            const id = opaqueIds.get(device.id)!;
            devices.set(id, device);
            return {
                groupMembers: device.groupMembers?.flatMap((member) => {
                    const memberId = opaqueIds.get(member.id);
                    return memberId
                        ? [
                              {
                                  id: memberId,
                                  isCoordinator:
                                      member.id === device.groupCoordinatorId ||
                                      member.id === device.id,
                                  name: member.name,
                              },
                          ]
                        : [];
                }),
                id,
                isGroupable:
                    /^uuid:RINCON/i.test(device.id) || Boolean(device.groupMembers?.length),
                isPair: Boolean(device.isPair),
                name: device.name,
            };
        });
        devicesBySession.set(session.id, devices);
        return json({ devices: responseDevices });
    };
};
