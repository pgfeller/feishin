import type { ReadableStream as NodeReadableStream } from 'node:stream/web';

import { chmod, lstat, unlink } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { Readable } from 'node:stream';

import { configureDlnaSoapClient } from '../shared/dlna/soap-client.ts';
import { createDlnaMediaProxy } from './dlna/media-proxy.ts';
import { createDlnaHandler } from './dlna/routes.ts';
import { createConfiguredServerResolver } from './dlna/server-config.ts';
import { nodeDlnaSoapTransport } from './dlna/soap-transport.ts';
import { createDlnaSpeedTranscoder } from './dlna/speed-transcoder.ts';

configureDlnaSoapClient(nodeDlnaSoapTransport, (message, error) => {
    const detail = error instanceof Error ? ` (${error.name})` : '';
    process.stderr.write(`${message}${detail}\n`);
});

const mediaBaseUrl = process.env.DLNA_MEDIA_BASE_URL?.trim() ?? '';
const mediaProxy = mediaBaseUrl ? createDlnaMediaProxy({ baseUrl: mediaBaseUrl }) : null;
const speedTranscoder = mediaProxy
    ? createDlnaSpeedTranscoder({ mediaUrlProvider: mediaProxy })
    : null;
const handler = createDlnaHandler({
    resolveServer: createConfiguredServerResolver([
        process.env.SERVER_URL ?? '',
        process.env.REMOTE_URL ?? '',
    ]),
    ...(mediaProxy ? { mediaUrlProvider: mediaProxy } : {}),
    ...(speedTranscoder ? { speedUrlProvider: speedTranscoder } : {}),
});

export async function startDlnaApiServer(): Promise<Server> {
    const socketPath = process.env.DLNA_API_SOCKET;
    if (socketPath && socketPath !== '/run/dlna/api.sock') {
        throw new Error('Invalid DLNA API socket path');
    }

    if (socketPath) {
        try {
            const existing = await lstat(socketPath);
            if (!existing.isSocket()) throw new Error('DLNA API socket path is not a socket');
            await unlink(socketPath);
        } catch (error) {
            if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
                throw error;
            }
        }
    }

    const port = Number(process.env.DLNA_API_PORT ?? 9191);
    if (!socketPath && (!Number.isInteger(port) || port < 1 || port > 65535)) {
        throw new Error('Invalid DLNA API port');
    }

    const server = createServer((incoming, outgoing) => {
        void handleRequest(incoming, outgoing);
    });
    server.headersTimeout = 5000;
    server.keepAliveTimeout = 5000;
    server.requestTimeout = 20000;

    await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        if (socketPath) server.listen(socketPath, resolve);
        else server.listen(port, '127.0.0.1', resolve);
    });

    if (socketPath) {
        await chmod(socketPath, 0o660);
        process.stderr.write(`[DLNA] API listening on ${socketPath}\n`);
    } else {
        process.stderr.write(`[DLNA] API listening on 127.0.0.1:${port}\n`);
    }
    return server;
}

export async function startDlnaMediaServer(): Promise<null | Server> {
    const proxy = mediaProxy;
    if (!proxy) return null;

    const port = Number(process.env.DLNA_MEDIA_PORT ?? 9192);
    const mediaUrl = new URL(mediaBaseUrl);
    if (
        !Number.isInteger(port) ||
        port < 1024 ||
        port > 65535 ||
        !mediaUrl.port ||
        Number(mediaUrl.port) !== port
    ) {
        throw new Error('DLNA_MEDIA_BASE_URL must use the configured DLNA_MEDIA_PORT');
    }

    const bindAddress = process.env.DLNA_MEDIA_BIND ?? '0.0.0.0';
    const server = createServer((incoming, outgoing) => {
        void handleMediaRequest(incoming, outgoing, proxy);
    });
    server.headersTimeout = 5000;
    server.keepAliveTimeout = 5000;
    server.requestTimeout = 0;

    await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, bindAddress, resolve);
    });
    process.stderr.write(`[DLNA] Renderer media endpoint listening on ${bindAddress}:${port}\n`);
    return server;
}

export function stopDlnaSpeedTranscoder(): void {
    speedTranscoder?.destroy();
}

async function handleMediaRequest(
    incoming: IncomingMessage,
    outgoing: ServerResponse,
    proxy: NonNullable<typeof mediaProxy>,
): Promise<void> {
    const controller = new AbortController();
    outgoing.once('close', () => {
        if (!outgoing.writableEnded) controller.abort();
    });
    try {
        const headers = new Headers();
        for (const [name, value] of Object.entries(incoming.headers)) {
            if (typeof value === 'string') headers.set(name, value);
            else if (Array.isArray(value)) headers.set(name, value.join(', '));
        }
        const request = new Request(new URL(incoming.url ?? '/', 'http://media.local'), {
            headers,
            method: incoming.method,
            signal: controller.signal,
        });
        const response = await proxy.handle(request);
        outgoing.writeHead(response.status, Object.fromEntries(response.headers.entries()));
        if (!response.body) {
            outgoing.end();
            return;
        }
        const stream = Readable.fromWeb(response.body as unknown as NodeReadableStream<Uint8Array>);
        stream.once('error', () => {
            if (outgoing.headersSent) outgoing.destroy();
            else outgoing.writeHead(502).end();
        });
        stream.pipe(outgoing);
    } catch (error) {
        const name = error instanceof Error ? error.name : 'unknown';
        process.stderr.write(`[DLNA] Media request failed (${name})\n`);
        if (!outgoing.headersSent) outgoing.writeHead(500, { 'Cache-Control': 'no-store' });
        outgoing.end();
    }
}

async function handleRequest(incoming: IncomingMessage, outgoing: ServerResponse): Promise<void> {
    try {
        const host = incoming.headers.host;
        if (!host) {
            outgoing.writeHead(400).end();
            return;
        }
        const protocol = incoming.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http';
        const url = new URL(incoming.url ?? '/', `${protocol}://${host}`);

        if (url.pathname === '/health' && incoming.method === 'GET') {
            outgoing.writeHead(200, { 'Cache-Control': 'no-store' }).end('ok');
            return;
        }

        const headers = new Headers();
        for (const [name, value] of Object.entries(incoming.headers)) {
            if (typeof value === 'string') headers.set(name, value);
            else if (Array.isArray(value)) headers.set(name, value.join(', '));
        }

        const body =
            incoming.method === 'GET' || incoming.method === 'HEAD'
                ? undefined
                : (Readable.toWeb(incoming) as ReadableStream<Uint8Array>);
        const request = new Request(url, {
            body,
            duplex: body ? 'half' : undefined,
            headers,
            method: incoming.method,
        } as RequestInit);
        const response = await handler(request);

        outgoing.writeHead(response.status, Object.fromEntries(response.headers.entries()));
        outgoing.end(response.body ? Buffer.from(await response.arrayBuffer()) : undefined);
    } catch (error) {
        const name = error instanceof Error ? error.name : 'unknown';
        process.stderr.write(`[DLNA] API request failed (${name})\n`);
        if (!outgoing.headersSent) outgoing.writeHead(500, { 'Cache-Control': 'no-store' });
        outgoing.end(JSON.stringify({ error: 'Internal server error' }));
    }
}
