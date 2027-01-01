import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { DlnaSession } from './auth.ts';
import type { DlnaMediaUrlProvider } from './media-proxy.ts';

import { allowedMediaUrl } from './commands.ts';

const MAX_ACTIVE_JOBS = 2;
const MAX_OUTPUT_BYTES = 256 * 1024 * 1024;
const MAX_TOTAL_OUTPUT_BYTES = 1024 * 1024 * 1024;
const MAX_OUTPUTS_PER_SESSION = 2;
const MAX_PROCESS_MS = 120_000;
const OUTPUT_TTL_MS = 30 * 60 * 1000;

export interface DlnaSpeedUrlProvider {
    cancelSession: (sessionId: string) => void;
    createUrl: (
        session: DlnaSession,
        sourceUrl: string,
        speed: number,
        preservePitch: boolean,
    ) => Promise<string>;
    destroy: () => void;
    revokeSession: (sessionId: string) => void;
}

interface ActiveJob {
    controller: AbortController;
    inputUrl?: string;
    key: string;
    promise: Promise<string>;
}

interface OutputFile {
    createdAt: number;
    directory: string;
    expirationTimer: NodeJS.Timeout | null;
    key: string;
    session: DlnaSession;
    size: number;
    url: string;
}

type RunProcess = (args: string[], signal: AbortSignal) => Promise<void>;

export function createDlnaSpeedTranscoder({
    maxActiveJobs = MAX_ACTIVE_JOBS,
    maxProcessMs = MAX_PROCESS_MS,
    mediaUrlProvider,
    onError = (error) => {
        const name = error instanceof Error ? error.name : 'unknown';
        process.stderr.write(`[DLNA] Speed transcode failed (${name})\n`);
    },
    runProcess = runFfmpeg,
}: {
    maxActiveJobs?: number;
    maxProcessMs?: number;
    mediaUrlProvider: DlnaMediaUrlProvider;
    onError?: (error: unknown) => void;
    runProcess?: RunProcess;
}) {
    const createFileUrl = (session: DlnaSession, filePath: string) => {
        const create = mediaUrlProvider.createFileUrl;
        if (!create) throw new Error('DLNA media proxy does not support transformed files');
        return create(session, filePath);
    };
    const revokeUrl = (session: DlnaSession, value: string) => {
        const revoke = mediaUrlProvider.revokeUrl;
        if (!revoke) throw new Error('DLNA media proxy cannot revoke transformed media');
        revoke(session, value);
    };
    const activeBySession = new Map<string, ActiveJob>();
    const outputsBySession = new Map<string, OutputFile[]>();
    let activeJobs = 0;
    let totalOutputBytes = 0;

    const removeOutput = (session: DlnaSession, output: OutputFile) => {
        if (output.expirationTimer) clearTimeout(output.expirationTimer);
        revokeUrl(session, output.url);
        void rm(output.directory, { force: true, recursive: true }).catch(onError);
        totalOutputBytes -= output.size;
        const outputs = outputsBySession.get(session.id);
        if (!outputs) return;
        const remaining = outputs.filter((item) => item !== output);
        if (remaining.length) outputsBySession.set(session.id, remaining);
        else outputsBySession.delete(session.id);
    };

    return {
        cancelSession: (sessionId: string) => {
            activeBySession.get(sessionId)?.controller.abort();
        },
        createUrl: async (
            session: DlnaSession,
            sourceUrl: string,
            speed: number,
            preservePitch: boolean,
        ): Promise<string> => {
            const allowedSource = allowedMediaUrl(sourceUrl, session.serverUrl);
            if (!Number.isFinite(speed) || speed < 0.5 || speed > 2) {
                throw new Error('Unsupported DLNA playback speed');
            }
            if (typeof preservePitch !== 'boolean') {
                throw new Error('Invalid pitch preservation setting');
            }
            const key = createHash('sha256')
                .update(`${allowedSource}\n${speed}\n${preservePitch}`)
                .digest('hex');
            const completed = outputsBySession.get(session.id) ?? [];
            const cached = completed.find((output) => output.key === key);
            if (cached) {
                try {
                    await stat(join(cached.directory, 'audio.mp3'));
                    return cached.url;
                } catch {
                    removeOutput(session, cached);
                }
            }
            const existingJob = activeBySession.get(session.id);
            if (existingJob?.key === key) return existingJob.promise;
            if (existingJob) existingJob.controller.abort();
            if (activeJobs >= maxActiveJobs) throw new Error('DLNA speed processing is busy');

            const job: ActiveJob = {
                controller: new AbortController(),
                key,
                promise: Promise.resolve(''),
            };
            const promise = createOutput(
                session,
                allowedSource,
                speed,
                preservePitch,
                key,
                job,
                maxProcessMs,
            );
            job.promise = promise;
            activeBySession.set(session.id, job);
            return promise;
        },
        destroy: () => {
            for (const job of activeBySession.values()) job.controller.abort();
            for (const [sessionId, outputs] of outputsBySession) {
                for (const output of outputs) {
                    revokeUrl(output.session, output.url);
                    void rm(output.directory, { force: true, recursive: true }).catch(onError);
                }
                outputsBySession.delete(sessionId);
            }
        },
        revokeSession: (sessionId: string) => {
            activeBySession.get(sessionId)?.controller.abort();
            for (const output of outputsBySession.get(sessionId) ?? []) {
                removeOutput(output.session, output);
            }
        },
    };

    async function createOutput(
        session: DlnaSession,
        sourceUrl: string,
        speed: number,
        preservePitch: boolean,
        key: string,
        job: ActiveJob,
        maxProcessMs: number,
    ): Promise<string> {
        activeJobs += 1;
        let directory = '';
        try {
            directory = await mkdtemp(join(tmpdir(), 'feishin-dlna-speed-'));
            if (job.controller.signal.aborted) throw new Error('DLNA speed processing cancelled');
            const outputPath = join(directory, 'audio.mp3');
            job.inputUrl = mediaUrlProvider.createUrl(session, sourceUrl);
            const timeout = setTimeout(() => job.controller.abort(), maxProcessMs);
            try {
                await runProcess(
                    ffmpegArguments(job.inputUrl, outputPath, speed, preservePitch),
                    job.controller.signal,
                );
            } finally {
                clearTimeout(timeout);
            }
            if (job.controller.signal.aborted) {
                throw new Error('DLNA speed processing cancelled or timed out');
            }
            const output = await stat(outputPath);
            if (!output.isFile() || output.size === 0 || output.size >= MAX_OUTPUT_BYTES) {
                throw new Error('DLNA speed output exceeded its limit or was empty');
            }
            if (totalOutputBytes + output.size > MAX_TOTAL_OUTPUT_BYTES) {
                throw new Error('DLNA speed output storage is full');
            }
            if (job.controller.signal.aborted) throw new Error('DLNA speed processing cancelled');
            revokeUrl(session, job.inputUrl);
            const url = createFileUrl(session, outputPath);
            const file: OutputFile = {
                createdAt: Date.now(),
                directory,
                expirationTimer: null,
                key,
                session,
                size: output.size,
                url,
            };
            const expirationTimer = setTimeout(
                () => removeOutput(session, file),
                Math.max(0, Math.min(OUTPUT_TTL_MS, session.expiresAt - Date.now())),
            );
            expirationTimer.unref();
            file.expirationTimer = expirationTimer;
            const outputs = outputsBySession.get(session.id) ?? [];
            outputs.push(file);
            outputsBySession.set(session.id, outputs);
            totalOutputBytes += output.size;
            while (outputs.length > MAX_OUTPUTS_PER_SESSION) {
                const oldest = outputs.reduce((a, b) => (a.createdAt < b.createdAt ? a : b));
                removeOutput(session, oldest);
            }
            return url;
        } catch (error) {
            if (job.inputUrl) revokeUrl(session, job.inputUrl);
            if (directory) await rm(directory, { force: true, recursive: true });
            onError(error);
            throw error;
        } finally {
            if (activeBySession.get(session.id) === job) activeBySession.delete(session.id);
            activeJobs -= 1;
        }
    }
}

function ffmpegArguments(
    inputUrl: string,
    outputPath: string,
    speed: number,
    preservePitch: boolean,
): string[] {
    const audioFilter = preservePitch
        ? `atempo=${speed.toFixed(6)}`
        : `aresample=44100,asetrate=${Math.round(44100 * speed)},aresample=44100`;
    return [
        '-hide_banner',
        '-loglevel',
        'error',
        '-nostdin',
        '-protocol_whitelist',
        'http,https,tcp,tls,crypto',
        '-i',
        inputUrl,
        '-vn',
        '-af',
        audioFilter,
        '-map_metadata',
        '0',
        '-f',
        'mp3',
        '-fs',
        String(MAX_OUTPUT_BYTES),
        '-y',
        outputPath,
    ];
}

async function runFfmpeg(args: string[], signal: AbortSignal): Promise<void> {
    const child = spawn('ffmpeg', args, { stdio: 'ignore' });
    const abort = () => child.kill('SIGKILL');
    signal.addEventListener('abort', abort, { once: true });
    try {
        await new Promise<void>((resolve, reject) => {
            child.once('error', reject);
            child.once('close', (code) => {
                if (code === 0) resolve();
                else reject(new Error(`FFmpeg exited with code ${code}`));
            });
        });
    } finally {
        signal.removeEventListener('abort', abort);
    }
}
