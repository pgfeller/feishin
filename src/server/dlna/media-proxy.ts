import { randomBytes } from 'node:crypto';
import { open, stat, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, sep } from 'node:path';

import type { DlnaSession } from './auth.ts';

import { allowedMediaUrl } from './commands.ts';

const TOKEN_TTL_MS = 30 * 60 * 1000;
const MAX_TOKENS_PER_SESSION = 16;
const MAX_MEDIA_TOKENS = 4096;
const MAX_ACTIVE_MEDIA_REQUESTS = 64;
const MAX_ACTIVE_MEDIA_REQUESTS_PER_SESSION = 8;
const MAX_REDIRECTS = 3;
const UPSTREAM_HEADERS_TIMEOUT_MS = 10_000;

export interface DlnaMediaUrlProvider {
    createFileUrl?: (session: DlnaSession, filePath: string) => string;
    createUrl: (session: DlnaSession, sourceUrl: string) => string;
    isIssuedUrl?: (session: DlnaSession, value: string) => boolean;
    revokeSession: (sessionId: string) => void;
    revokeUrl?: (session: DlnaSession, value: string) => void;
}

interface MediaToken {
    createdAt: number;
    expiresAt: number;
    filePath?: string;
    session: DlnaSession;
    sourceUrl?: string;
}

export function createDlnaMediaProxy({
    baseUrl,
    fetchImpl = fetch,
    now = Date.now,
    onError = (error) => {
        const name = error instanceof Error ? error.name : 'unknown';
        process.stderr.write(`[DLNA] Media proxy request failed (${name})\n`);
    },
}: {
    baseUrl: string;
    fetchImpl?: typeof fetch;
    now?: () => number;
    onError?: (error: unknown) => void;
}) {
    const mediaBaseUrl = parseMediaBaseUrl(baseUrl);
    const tokens = new Map<string, MediaToken>();
    const activeBySession = new Map<string, Set<AbortController>>();
    const tokenTimers = new Map<string, NodeJS.Timeout>();
    let activeRequests = 0;
    const removeToken = (token: string) => {
        const entry = tokens.get(token);
        if (!entry) return;
        tokens.delete(token);
        const timer = tokenTimers.get(token);
        if (timer) clearTimeout(timer);
        tokenTimers.delete(token);
        if (entry.filePath) {
            void unlink(entry.filePath).catch((error) => {
                if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return;
                onError(error);
            });
        }
    };
    const createToken = (
        session: DlnaSession,
        source: { filePath: string } | { sourceUrl: string },
    ) => {
        pruneExpiredTokens(tokens, now(), removeToken);
        const ownedTokens = [...tokens.entries()]
            .filter(([, entry]) => entry.session.id === session.id)
            .sort((a, b) => a[1].createdAt - b[1].createdAt);
        while (ownedTokens.length >= MAX_TOKENS_PER_SESSION) {
            const [oldest] = ownedTokens.shift()!;
            removeToken(oldest);
        }
        while (tokens.size >= MAX_MEDIA_TOKENS) {
            const oldest = tokens.keys().next().value;
            if (!oldest) break;
            removeToken(oldest);
        }
        const token = randomBytes(32).toString('base64url');
        const expiresAt = Math.min(now() + TOKEN_TTL_MS, session.expiresAt);
        tokens.set(token, { createdAt: now(), expiresAt, session, ...source });
        if ('filePath' in source) {
            const timer = setTimeout(() => removeToken(token), Math.max(0, expiresAt - now()));
            timer.unref();
            tokenTimers.set(token, timer);
        }
        return new URL(`media/${token}`, mediaBaseUrl).href;
    };

    return {
        createFileUrl: (session: DlnaSession, filePath: string) => {
            const absolutePath = resolve(filePath);
            if (!absolutePath.startsWith(`${resolve(tmpdir())}${sep}`)) {
                throw new Error('DLNA media files must be inside the system temp directory');
            }
            return createToken(session, { filePath: absolutePath });
        },
        createUrl: (session: DlnaSession, sourceUrl: string) =>
            createToken(session, { sourceUrl: allowedMediaUrl(sourceUrl, session.serverUrl) }),
        handle: async (request: Request): Promise<Response> => {
            const url = new URL(request.url);
            const token = tokenFromPath(url.pathname, mediaBaseUrl.pathname);
            const entry = token ? tokens.get(token) : undefined;
            pruneExpiredTokens(tokens, now(), removeToken);
            if (!entry || entry.expiresAt <= now() || entry.session.expiresAt <= now()) {
                if (token) removeToken(token);
                return new Response(null, {
                    headers: { 'Cache-Control': 'no-store' },
                    status: 404,
                });
            }
            if (!['GET', 'HEAD'].includes(request.method)) {
                return new Response(null, {
                    headers: { Allow: 'GET, HEAD', 'Cache-Control': 'no-store' },
                    status: 405,
                });
            }
            const active = activeBySession.get(entry.session.id) ?? new Set<AbortController>();
            if (
                activeRequests >= MAX_ACTIVE_MEDIA_REQUESTS ||
                active.size >= MAX_ACTIVE_MEDIA_REQUESTS_PER_SESSION
            ) {
                return new Response(null, {
                    headers: { 'Cache-Control': 'no-store' },
                    status: 429,
                });
            }
            const controller = new AbortController();
            active.add(controller);
            activeBySession.set(entry.session.id, active);
            activeRequests += 1;
            let released = false;
            const release = () => {
                if (released) return;
                released = true;
                clearTimeout(expirationTimer);
                active.delete(controller);
                if (active.size === 0) activeBySession.delete(entry.session.id);
                activeRequests -= 1;
            };
            const expirationTimer = setTimeout(
                () => controller.abort(),
                Math.max(0, entry.expiresAt - now()),
            );
            const requestSignal = AbortSignal.any([controller.signal, request.signal]);

            try {
                const method = request.method === 'HEAD' ? 'HEAD' : 'GET';
                const upstream = entry.filePath
                    ? await fileResponse(entry.filePath, method, request.headers.get('range'))
                    : await fetchSource({
                          entry,
                          fetchImpl,
                          method,
                          range: request.headers.get('range'),
                          requestSignal,
                      });
                if (![200, 206, 404, 416].includes(upstream.status)) {
                    await upstream.body?.cancel();
                    release();
                    return new Response(null, {
                        headers: { 'Cache-Control': 'no-store' },
                        status: upstream.status === 404 ? 404 : 502,
                    });
                }
                if (upstream.status === 404) {
                    release();
                    return new Response(null, {
                        headers: { 'Cache-Control': 'no-store' },
                        status: 404,
                    });
                }
                const headers = new Headers({ 'Cache-Control': 'no-store' });
                for (const name of [
                    'accept-ranges',
                    'content-length',
                    'content-range',
                    'content-type',
                    'etag',
                    'last-modified',
                ]) {
                    const value = upstream.headers.get(name);
                    if (value) headers.set(name, value);
                }
                if (method === 'HEAD') await upstream.body?.cancel();
                if (method === 'HEAD' || !upstream.body) release();
                return new Response(
                    method === 'HEAD' || !upstream.body
                        ? null
                        : trackBody(upstream.body, release, requestSignal),
                    {
                        headers,
                        status: upstream.status,
                    },
                );
            } catch (error) {
                release();
                onError(error);
                return new Response(null, {
                    headers: { 'Cache-Control': 'no-store' },
                    status: 502,
                });
            }
        },
        isIssuedUrl: (session: DlnaSession, value: string) => {
            try {
                const url = new URL(value);
                const token = tokenFromPath(url.pathname, mediaBaseUrl.pathname);
                const entry = token ? tokens.get(token) : undefined;
                return Boolean(
                    url.origin === mediaBaseUrl.origin &&
                    entry?.session.id === session.id &&
                    entry.expiresAt > now() &&
                    entry.session.expiresAt > now(),
                );
            } catch {
                return false;
            }
        },
        revokeSession: (sessionId: string) => {
            for (const [token, entry] of tokens) {
                if (entry.session.id === sessionId) removeToken(token);
            }
            for (const controller of activeBySession.get(sessionId) ?? []) controller.abort();
        },
        revokeUrl: (session: DlnaSession, value: string) => {
            try {
                const url = new URL(value);
                const token = tokenFromPath(url.pathname, mediaBaseUrl.pathname);
                if (
                    url.origin === mediaBaseUrl.origin &&
                    tokens.get(token ?? '')?.session.id === session.id
                ) {
                    if (token) removeToken(token);
                }
            } catch {
                return;
            }
        },
    };
}

async function fetchSource({
    entry,
    fetchImpl,
    method,
    range,
    requestSignal,
}: {
    entry: MediaToken;
    fetchImpl: typeof fetch;
    method: 'GET' | 'HEAD';
    range: null | string;
    requestSignal: AbortSignal;
}): Promise<Response> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), UPSTREAM_HEADERS_TIMEOUT_MS);
    try {
        if (!entry.sourceUrl) throw new Error('Media token has no source URL');
        let target = new URL(entry.sourceUrl);
        for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
            const response = await fetchImpl(target, {
                headers: {
                    Authorization: `MediaBrowser Client="Feishin", Device="DLNA Service", DeviceId="feishin-dlna-service", Token="${entry.session.credential}"`,
                    ...(range ? { Range: range } : {}),
                },
                method,
                redirect: 'manual',
                signal: AbortSignal.any([controller.signal, requestSignal]),
            });
            if (response.status < 300 || response.status > 399) return response;
            const location = response.headers.get('location');
            await response.body?.cancel();
            if (!location || redirects === MAX_REDIRECTS) throw new Error('Invalid redirect');
            target = new URL(location, target);
            allowedMediaUrl(target.href, entry.session.serverUrl);
        }
        throw new Error('Too many redirects');
    } finally {
        clearTimeout(timeout);
    }
}

async function fileBody(
    filePath: string,
    start: number,
    end: number,
): Promise<ReadableStream<Uint8Array>> {
    const handle = await open(filePath, 'r');
    let position = start;
    let closed = false;
    const close = async () => {
        if (closed) return;
        closed = true;
        await handle.close();
    };
    return new ReadableStream({
        cancel: close,
        pull: async (controller) => {
            if (position > end) {
                controller.close();
                await close();
                return;
            }
            const buffer = Buffer.alloc(Math.min(64 * 1024, end - position + 1));
            try {
                const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
                if (bytesRead === 0) {
                    controller.close();
                    await close();
                    return;
                }
                position += bytesRead;
                controller.enqueue(new Uint8Array(buffer.buffer, buffer.byteOffset, bytesRead));
            } catch (error) {
                controller.error(error);
                await close();
            }
        },
    });
}

async function fileResponse(
    filePath: string,
    method: 'GET' | 'HEAD',
    range: null | string,
): Promise<Response> {
    let file;
    try {
        file = await stat(filePath);
    } catch {
        return new Response(null, { status: 404 });
    }
    if (!file.isFile()) return new Response(null, { status: 404 });
    const headers = new Headers({
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-store',
        'Content-Type': 'audio/mpeg',
    });
    if (!range) {
        headers.set('Content-Length', String(file.size));
        if (method === 'HEAD') return new Response(null, { headers });
        return new Response(await fileBody(filePath, 0, file.size - 1), {
            headers,
        });
    }

    const selected = parseByteRange(range, file.size);
    if (!selected) {
        headers.set('Content-Range', `bytes */${file.size}`);
        return new Response(null, { headers, status: 416 });
    }
    const { end, start } = selected;
    headers.set('Content-Length', String(end - start + 1));
    headers.set('Content-Range', `bytes ${start}-${end}/${file.size}`);
    if (method === 'HEAD') return new Response(null, { headers, status: 206 });
    return new Response(await fileBody(filePath, start, end), {
        headers,
        status: 206,
    });
}

function parseByteRange(value: string, size: number): null | { end: number; start: number } {
    const match = /^bytes=(\d*)-(\d*)$/.exec(value);
    if (!match || size === 0 || (!match[1] && !match[2])) return null;
    if (!match[1]) {
        const suffixLength = Number(match[2]);
        if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) return null;
        return { end: size - 1, start: Math.max(0, size - suffixLength) };
    }
    const start = Number(match[1]);
    const end = match[2] ? Number(match[2]) : size - 1;
    if (
        !Number.isSafeInteger(start) ||
        !Number.isSafeInteger(end) ||
        start >= size ||
        end < start
    ) {
        return null;
    }
    return { end: Math.min(end, size - 1), start };
}

function parseMediaBaseUrl(value: string): URL {
    const url = new URL(value);
    if (url.protocol !== 'http:' || url.username || url.password || url.search || url.hash) {
        throw new Error('Invalid DLNA media base URL');
    }
    url.pathname = `${url.pathname.replace(/\/+$/, '')}/`;
    return url;
}

function pruneExpiredTokens(
    tokens: Map<string, MediaToken>,
    now: number,
    removeToken: (token: string) => void,
): void {
    for (const [token, entry] of tokens) {
        if (entry.expiresAt <= now || entry.session.expiresAt <= now) removeToken(token);
    }
}

function tokenFromPath(pathname: string, basePath: string): null | string {
    const relative = pathname.slice(basePath.length);
    const match = /^media\/([A-Za-z0-9_-]{43})$/.exec(relative);
    return match?.[1] ?? null;
}

function trackBody(
    body: ReadableStream<Uint8Array>,
    release: () => void,
    signal: AbortSignal,
): ReadableStream<Uint8Array> {
    const reader = body.getReader();
    const onAbort = () => {
        void reader.cancel().catch(() => {});
    };
    signal.addEventListener('abort', onAbort, { once: true });
    const finish = () => {
        signal.removeEventListener('abort', onAbort);
        release();
    };
    return new ReadableStream({
        cancel: async (reason) => {
            try {
                await reader.cancel(reason);
            } finally {
                finish();
            }
        },
        pull: async (controller) => {
            try {
                const chunk = await reader.read();
                if (chunk.done) {
                    controller.close();
                    finish();
                } else {
                    controller.enqueue(chunk.value);
                }
            } catch (error) {
                controller.error(error);
                finish();
            }
        },
    });
}
