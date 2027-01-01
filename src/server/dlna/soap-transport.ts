import http from 'node:http';
import https from 'node:https';

import type { DlnaSoapTransport } from '../../shared/dlna/soap-client.ts';

const MAX_SOAP_RESPONSE_BYTES = 1024 * 1024;

export const nodeDlnaSoapTransport: DlnaSoapTransport = (url, headers, body, timeoutMs) =>
    new Promise((resolve, reject) => {
        let target: URL;
        try {
            target = new URL(url);
        } catch {
            reject(new Error('Invalid renderer control URL'));
            return;
        }
        if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password) {
            reject(new Error('Invalid renderer control URL'));
            return;
        }

        const request = (target.protocol === 'https:' ? https : http).request(
            target,
            {
                headers,
                method: 'POST',
                timeout: timeoutMs,
            },
            (response) => {
                let responseBody = '';
                let responseSize = 0;
                response.on('data', (chunk: Buffer) => {
                    responseSize += chunk.byteLength;
                    if (responseSize > MAX_SOAP_RESPONSE_BYTES) {
                        response.destroy(new Error('Renderer response too large'));
                        return;
                    }
                    responseBody += chunk.toString();
                });
                response.on('end', () => {
                    resolve({
                        body: responseBody,
                        status: response.statusCode ?? 0,
                    });
                });
                response.on('error', reject);
            },
        );
        request.on('timeout', () => request.destroy(new Error('Renderer request timed out')));
        request.on('error', reject);
        request.end(body);
    });
