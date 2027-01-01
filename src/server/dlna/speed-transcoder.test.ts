import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import type { DlnaSession } from './auth.ts';

import { createDlnaMediaProxy } from './media-proxy.ts';
import { createDlnaSpeedTranscoder } from './speed-transcoder.ts';

const session: DlnaSession = {
    credential: 'secret',
    expiresAt: Date.now() + 60_000,
    id: 'opaque-session',
    serverId: 'configured-server',
    serverUrl: 'http://jellyfin.local:8096',
    userId: 'user-1',
};

const sourceUrl = 'http://jellyfin.local:8096/Audio/item/stream';
const ffmpegAvailable = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;

test('transcodes only configured-server sources and serves the result via an opaque media URL', async () => {
    const mediaUrlProvider = createDlnaMediaProxy({
        baseUrl: 'http://192.168.1.5:9192',
        fetchImpl: async () => new Response('source audio'),
    });
    let args: string[] = [];
    const transcoder = createDlnaSpeedTranscoder({
        mediaUrlProvider,
        runProcess: async (processArgs) => {
            args = processArgs;
            await writeFile(processArgs.at(-1)!, 'transcoded audio');
        },
    });
    try {
        await assert.rejects(transcoder.createUrl(session, 'http://127.0.0.1/admin', 1.5, true));
        const outputUrl = await transcoder.createUrl(session, sourceUrl, 1.5, true);
        assert.equal(mediaUrlProvider.isIssuedUrl(session, outputUrl), true);
        assert.ok(args.some((value) => value === 'atempo=1.500000'));
        assert.ok(
            args.some((value) =>
                /^http:\/\/192\.168\.1\.5:9192\/media\/[A-Za-z0-9_-]{43}$/.test(value),
            ),
        );
        const response = await mediaUrlProvider.handle(new Request(outputUrl));
        assert.equal(await response.text(), 'transcoded audio');
        assert.equal(await readFile(args.at(-1)!, 'utf8'), 'transcoded audio');
        transcoder.revokeSession(session.id);
        mediaUrlProvider.revokeSession(session.id);
    } finally {
        transcoder.destroy();
    }
});

test(
    'transcodes and streams a real audio sample through the configured-server relay',
    { skip: !ffmpegAvailable },
    async () => {
        const directory = await mkdtemp(join(tmpdir(), 'dlna-speed-integration-'));
        const sourcePath = join(directory, 'source.wav');
        const generated = spawnSync(
            'ffmpeg',
            [
                '-hide_banner',
                '-loglevel',
                'error',
                '-f',
                'lavfi',
                '-i',
                'sine=frequency=440:duration=1',
                '-c:a',
                'pcm_s16le',
                '-y',
                sourcePath,
            ],
            { stdio: 'ignore' },
        );
        assert.equal(generated.status, 0);
        const source = await readFile(sourcePath);
        const sourceServer = createServer((request, response) => {
            if (!request.headers.authorization?.includes('Token="secret"')) {
                response.writeHead(401).end();
                return;
            }
            response.writeHead(200, {
                'Content-Length': String(source.length),
                'Content-Type': 'audio/wav',
            });
            response.end(source);
        });
        const sourceOrigin = await listen(sourceServer);
        let mediaUrlProvider: null | ReturnType<typeof createDlnaMediaProxy> = null;
        const rendererServer = createServer(async (request, response) => {
            if (!mediaUrlProvider) {
                response.writeHead(500).end();
                return;
            }
            const host = request.headers.host;
            const url = `http://${host}${request.url ?? '/'}`;
            const proxied = await mediaUrlProvider.handle(new Request(url, { method: 'GET' }));
            response.writeHead(proxied.status, Object.fromEntries(proxied.headers.entries()));
            response.end(Buffer.from(await proxied.arrayBuffer()));
        });
        const rendererOrigin = await listen(rendererServer);
        const mediaProxy = createDlnaMediaProxy({
            baseUrl: `${rendererOrigin}/`,
        });
        mediaUrlProvider = mediaProxy;
        const transcoder = createDlnaSpeedTranscoder({ mediaUrlProvider: mediaProxy });
        const localSession = { ...session, serverUrl: sourceOrigin };
        try {
            const outputUrl = await transcoder.createUrl(
                localSession,
                `${sourceOrigin}/stream`,
                1.5,
                true,
            );
            const response = await mediaProxy.handle(new Request(outputUrl));
            const output = Buffer.from(await response.arrayBuffer());
            assert.equal(response.status, 200);
            assert.match(response.headers.get('content-type') ?? '', /audio\/mpeg/);
            assert.ok(output.byteLength > 1024);
            transcoder.revokeSession(localSession.id);
            mediaProxy.revokeSession(localSession.id);
        } finally {
            transcoder.destroy();
            await close(sourceServer);
            await close(rendererServer);
            await rm(directory, { force: true, recursive: true });
        }
    },
);

test('cancels a speed job when its process deadline expires', async () => {
    const mediaUrlProvider = createDlnaMediaProxy({ baseUrl: 'http://192.168.1.5:9192' });
    const transcoder = createDlnaSpeedTranscoder({
        maxProcessMs: 5,
        mediaUrlProvider,
        onError: () => {},
        runProcess: (_args, signal) =>
            new Promise((_, reject) => {
                signal.addEventListener('abort', () => reject(new Error('aborted')), {
                    once: true,
                });
            }),
    });
    try {
        await assert.rejects(transcoder.createUrl(session, sourceUrl, 1.25, false));
    } finally {
        transcoder.destroy();
        mediaUrlProvider.revokeSession(session.id);
    }
});

test('bounds concurrent FFmpeg jobs and cancels work for a stopped session', async () => {
    const mediaUrlProvider = createDlnaMediaProxy({ baseUrl: 'http://192.168.1.5:9192' });
    let markStarted = () => {};
    const started = new Promise<void>((resolve) => {
        markStarted = resolve;
    });
    const transcoder = createDlnaSpeedTranscoder({
        maxActiveJobs: 1,
        mediaUrlProvider,
        onError: () => {},
        runProcess: (_args, signal) =>
            new Promise((_, reject) => {
                markStarted();
                signal.addEventListener('abort', () => reject(new Error('aborted')), {
                    once: true,
                });
            }),
    });
    const activeJob = transcoder.createUrl(session, sourceUrl, 1.25, true);
    try {
        await started;
        await assert.rejects(
            transcoder.createUrl({ ...session, id: 'another-session' }, sourceUrl, 1.25, true),
            /busy/,
        );
        transcoder.cancelSession(session.id);
        await assert.rejects(activeJob, /aborted/);
    } finally {
        transcoder.destroy();
        mediaUrlProvider.revokeSession(session.id);
    }
});

test('rejects speeds outside the playback control range', async () => {
    const mediaUrlProvider = createDlnaMediaProxy({ baseUrl: 'http://192.168.1.5:9192' });
    const transcoder = createDlnaSpeedTranscoder({
        mediaUrlProvider,
        runProcess: async () => assert.fail('invalid speed must not spawn FFmpeg'),
    });
    try {
        await assert.rejects(transcoder.createUrl(session, sourceUrl, 2.1, true));
    } finally {
        transcoder.destroy();
        mediaUrlProvider.revokeSession(session.id);
    }
});

async function close(server: Server): Promise<void> {
    await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
    );
}

async function listen(server: Server): Promise<string> {
    await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    return `http://127.0.0.1:${address.port}`;
}
