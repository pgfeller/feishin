import { randomBytes } from 'node:crypto';

import packageJson from '../../../package.json' with { type: 'json' };

export type DlnaAuthOutcome =
    | { kind: 'authenticated'; session: DlnaSession }
    | { kind: 'invalid' }
    | { kind: 'rate_limited' }
    | { kind: 'timeout' }
    | { kind: 'upstream_error' };
export type DlnaServer = { id: string; url: string; userId: string };
export type DlnaSession = {
    credential: string;
    expiresAt: number;
    id: string;
    serverId: string;
    serverUrl: string;
    userId: string;
};
export const DLNA_SESSION_TTL_MS = 30 * 60 * 1000;
export const MAX_ACTIVE_DLNA_AUTH = 8;
export const MAX_LIVE_DLNA_SESSIONS = 1024;
const DEVICE_ID = 'feishin-dlna-service';
const MAX_CREDENTIAL_LENGTH = 1024;
const MAX_AUTH_RESPONSE_BYTES = 16 * 1024;

export const createDlnaSessions = ({
    fetchImpl = fetch,
    maxActiveAuth = MAX_ACTIVE_DLNA_AUTH,
    maxLiveSessions = MAX_LIVE_DLNA_SESSIONS,
    now = Date.now,
    resolveServer,
}: {
    fetchImpl?: typeof fetch;
    maxActiveAuth?: number;
    maxLiveSessions?: number;
    now?: () => number;
    resolveServer: (url: string, userId: string) => DlnaServer | null;
}) => {
    const sessions = new Map<string, DlnaSession>();
    let activeAuth = 0;

    return {
        authenticate: async (
            serverUrl: string,
            userId: string,
            credential: string,
        ): Promise<DlnaAuthOutcome> => {
            if (activeAuth >= maxActiveAuth) return { kind: 'rate_limited' };
            for (const [id, session] of sessions) {
                if (session.expiresAt <= now()) sessions.delete(id);
            }
            if (sessions.size >= maxLiveSessions) return { kind: 'rate_limited' };
            activeAuth += 1;
            try {
                return await authenticate(serverUrl, userId, credential);
            } finally {
                activeAuth -= 1;
            }
        },
        get: (id: string) => {
            const session = sessions.get(id);
            if (session && session.expiresAt > now()) return session;
            sessions.delete(id);
            return null;
        },
        getForOwner: (id: string, userId: string, serverId: string) => {
            const session = sessions.get(id);
            if (!session || session.expiresAt <= now()) {
                sessions.delete(id);
                return null;
            }
            return session.userId === userId && session.serverId === serverId ? session : null;
        },
        revoke: (id: string) => sessions.delete(id),
    };

    async function authenticate(
        serverUrl: string,
        userId: string,
        credential: string,
    ): Promise<DlnaAuthOutcome> {
        let server: DlnaServer | null;
        try {
            server = resolveServer(serverUrl, userId);
        } catch {
            return { kind: 'invalid' };
        }
        if (
            !server ||
            !userId ||
            userId.length > 256 ||
            !credential ||
            credential.length > MAX_CREDENTIAL_LENGTH ||
            [...credential].some((character) => {
                const code = character.charCodeAt(0);
                return code < 32 || code === 127 || character === '"';
            })
        )
            return { kind: 'invalid' };

        let base: URL;
        try {
            base = new URL(server.url);
        } catch {
            return { kind: 'invalid' };
        }
        if (
            !['http:', 'https:'].includes(base.protocol) ||
            base.username ||
            base.password ||
            base.search ||
            base.hash
        ) {
            return { kind: 'invalid' };
        }

        try {
            const response = await fetchImpl(
                new URL('Users/Me', base.href.endsWith('/') ? base : `${base.href}/`),
                {
                    headers: {
                        Authorization: `MediaBrowser Client="Feishin", Device="DLNA Service", DeviceId="${DEVICE_ID}", Version="${packageJson.version}", Token="${credential}"`,
                    },
                    redirect: 'manual',
                    signal: AbortSignal.timeout(5000),
                },
            );
            if (response.status === 401 || response.status === 403) return { kind: 'invalid' };
            if (!response.ok) return { kind: 'upstream_error' };
            const contentLength = Number(response.headers.get('content-length') ?? 0);
            if (contentLength > MAX_AUTH_RESPONSE_BYTES) {
                await response.body?.cancel();
                return { kind: 'upstream_error' };
            }
            const reader = response.body?.getReader();
            if (!reader) return { kind: 'upstream_error' };
            const decoder = new TextDecoder();
            let text = '';
            let size = 0;
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                size += value.byteLength;
                if (size > MAX_AUTH_RESPONSE_BYTES) {
                    await reader.cancel();
                    return { kind: 'upstream_error' };
                }
                text += decoder.decode(value, { stream: true });
            }
            const user = JSON.parse(text + decoder.decode()) as { Id?: unknown };
            if (user.Id !== userId || server.userId !== userId) return { kind: 'invalid' };
        } catch (error) {
            if (error instanceof Error && ['AbortError', 'TimeoutError'].includes(error.name)) {
                return { kind: 'timeout' };
            }
            return { kind: 'upstream_error' };
        }

        for (const [id, session] of sessions) {
            if (session.expiresAt <= now()) sessions.delete(id);
        }
        if (sessions.size >= maxLiveSessions) return { kind: 'rate_limited' };
        const session = {
            credential,
            expiresAt: now() + DLNA_SESSION_TTL_MS,
            id: randomBytes(32).toString('base64url'),
            serverId: server.id,
            serverUrl: server.url,
            userId,
        };
        sessions.set(session.id, session);
        return { kind: 'authenticated', session };
    }
};
