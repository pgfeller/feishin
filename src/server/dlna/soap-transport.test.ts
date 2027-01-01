import type { AddressInfo } from 'node:net';

import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';

import { nodeDlnaSoapTransport } from './soap-transport.ts';

test('sends SOAP requests and reads renderer responses', async () => {
    let receivedBody = '';
    const server = createServer((request, response) => {
        assert.equal(request.method, 'POST');
        assert.equal(request.headers.soapaction, '"urn:test#Play"');
        request.setEncoding('utf8');
        request.on('data', (chunk) => {
            receivedBody += chunk;
        });
        request.on('end', () => {
            response.writeHead(200, { 'Content-Type': 'text/xml' });
            response.end('<ok/>');
        });
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
        const address = server.address() as AddressInfo;
        const result = await nodeDlnaSoapTransport(
            `http://127.0.0.1:${address.port}/control`,
            { 'Content-Type': 'text/xml', SOAPAction: '"urn:test#Play"' },
            '<soap/>',
            1000,
        );
        assert.equal(result.status, 200);
        assert.equal(result.body, '<ok/>');
        assert.equal(receivedBody, '<soap/>');
    } finally {
        await new Promise<void>((resolve, reject) =>
            server.close((error) => (error ? reject(error) : resolve())),
        );
    }
});

test('rejects non-HTTP renderer URLs', async () => {
    await assert.rejects(
        nodeDlnaSoapTransport('file:///etc/passwd', {}, '', 1000),
        /Invalid renderer control URL/,
    );
});

test('rejects renderer responses above the configured size limit', async () => {
    const server = createServer((_request, response) => {
        response.end(Buffer.alloc(1024 * 1024 + 1));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
        const address = server.address() as AddressInfo;
        await assert.rejects(
            nodeDlnaSoapTransport(`http://127.0.0.1:${address.port}/control`, {}, '', 1000),
            /Renderer response too large/,
        );
    } finally {
        await new Promise<void>((resolve, reject) =>
            server.close((error) => (error ? reject(error) : resolve())),
        );
    }
});
