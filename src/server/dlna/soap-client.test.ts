import assert from 'node:assert/strict';
import test from 'node:test';

import {
    configureDlnaSoapClient,
    type DlnaDevice,
    play,
    setAVTransportURI,
} from '../../shared/dlna/soap-client.ts';

const device: DlnaDevice = {
    controlUrl: 'http://renderer.local/control',
    id: 'uuid:renderer-1',
    location: 'http://renderer.local/device.xml',
    name: 'Renderer',
    renderingControlUrl: 'http://renderer.local/rendering',
};

test('uses injected SOAP transport without logging stream URLs or response bodies', async () => {
    const calls: Array<{ body: string; url: string }> = [];
    const logs: string[] = [];
    configureDlnaSoapClient(
        async (url, _headers, body) => {
            calls.push({ body, url });
            return { body: '<ok/>', status: 200 };
        },
        (message) => logs.push(message),
    );

    await play(device);
    await setAVTransportURI(device, 'http://media.local/stream?api_key=secret', {
        title: 'Track',
    });

    assert.equal(calls[0].url, device.controlUrl);
    assert.match(calls[0].body, /<u:Play /);
    assert.match(calls[1].body, /http:\/\/media\.local\/stream\?api_key=secret/);
    assert.doesNotMatch(logs.join('\n'), /api_key=secret/);

    configureDlnaSoapClient(
        async () => ({ body: 'private upstream response', status: 500 }),
        () => {},
    );
    await assert.rejects(play(device), (error: Error) => {
        assert.doesNotMatch(error.message, /private upstream response/);
        return /status 500/.test(error.message);
    });
});
