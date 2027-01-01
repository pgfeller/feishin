import type { Server } from 'node:http';

import { unlink } from 'node:fs/promises';

import { startDlnaApiServer, startDlnaMediaServer, stopDlnaSpeedTranscoder } from './index.ts';

const socketPath = process.env.DLNA_API_SOCKET;
const mediaServer = await startDlnaMediaServer();
let server: Server;
try {
    server = await startDlnaApiServer();
} catch (error) {
    mediaServer?.close();
    throw error;
}
let stopping = false;

const stop = () => {
    if (stopping) return;
    stopping = true;
    stopDlnaSpeedTranscoder();
    server.close(async (error) => {
        if (error) {
            process.stderr.write(`[DLNA] API shutdown failed (${error.name})\n`);
            process.exitCode = 1;
        }
        if (socketPath) {
            try {
                await unlink(socketPath);
            } catch (unlinkError) {
                const code =
                    unlinkError instanceof Error && 'code' in unlinkError
                        ? unlinkError.code
                        : undefined;
                if (code !== 'ENOENT') {
                    process.stderr.write('[DLNA] Could not remove API socket during shutdown\n');
                    process.exitCode = 1;
                }
            }
        }
    });
    mediaServer?.close((error) => {
        if (error) {
            process.stderr.write(`[DLNA] Media server shutdown failed (${error.name})\n`);
            process.exitCode = 1;
        }
    });
};

process.once('SIGINT', stop);
process.once('SIGQUIT', stop);
process.once('SIGTERM', stop);
