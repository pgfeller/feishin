import assert from 'node:assert/strict';
import test from 'node:test';

import type { DlnaDevice } from '../../shared/dlna/soap-client.ts';

import { configureDlnaSoapClient } from '../../shared/dlna/soap-client.ts';
import { executeDlnaCommand } from './commands.ts';

const device: DlnaDevice = {
    controlUrl: 'http://192.168.1.20/control',
    id: 'uuid:renderer-1',
    location: 'http://192.168.1.20/device.xml',
    name: 'Renderer',
    renderingControlUrl: 'http://192.168.1.20/rendering',
};

test('executes SOAP commands for opaque devices without returning stream URLs', async () => {
    const sent: string[] = [];
    configureDlnaSoapClient(
        async (_url, _headers, body) => {
            sent.push(body);
            return { body: '<ok/>', status: 200 };
        },
        () => {},
    );

    const result = await executeDlnaCommand(device, 'https://jellyfin.local/media', {
        command: 'setUri',
        metadata: { mimeType: 'audio/mpeg', title: 'Track' },
        url: 'https://jellyfin.local/media/audio/1?api_key=secret',
    });
    assert.deepEqual(result, {});
    assert.match(sent[0], /api_key=secret/);
    await assert.rejects(
        executeDlnaCommand(device, 'https://jellyfin.local/media', {
            command: 'setUri',
            metadata: { title: 'Track' },
            url: 'http://attacker.local/stream',
        }),
        /configured server/,
    );
    assert.equal(sent.length, 1);
});

test('rewrites current and next media commands through the tokenized media endpoint', async () => {
    const soapBodies: string[] = [];
    configureDlnaSoapClient(
        async (_url, _headers, body) => {
            soapBodies.push(body);
            return { body: '<ok/>', status: 200 };
        },
        () => {},
    );
    const createMediaUrl = (sourceUrl: string) => {
        assert.match(sourceUrl, /^https:\/\/jellyfin\.local\/media\/audio\//);
        assert.match(sourceUrl, /api_key=private/);
        return 'http://192.168.1.5:9192/media/opaque-token';
    };

    await executeDlnaCommand(
        device,
        'https://jellyfin.local/media',
        {
            command: 'setUri',
            metadata: { mimeType: 'audio/mpeg', title: 'Track' },
            url: 'https://jellyfin.local/media/audio/1?api_key=private',
        },
        new Map(),
        { createMediaUrl },
    );
    await executeDlnaCommand(
        device,
        'https://jellyfin.local/media',
        {
            command: 'setNextUri',
            metadata: { mimeType: 'audio/mpeg', title: 'Next' },
            url: 'https://jellyfin.local/media/audio/2?api_key=private',
        },
        new Map(),
        { createMediaUrl },
    );

    assert.equal(soapBodies.length, 2);
    assert.match(soapBodies[0], /http:\/\/192\.168\.1\.5:9192\/media\/opaque-token/);
    assert.doesNotMatch(soapBodies[0], /api_key=private/);
    assert.match(soapBodies[1], /http:\/\/192\.168\.1\.5:9192\/media\/opaque-token/);
    assert.doesNotMatch(soapBodies[1], /api_key=private/);
});

test('transcodes current and queued URLs only for validated playback speeds', async () => {
    const soapBodies: string[] = [];
    configureDlnaSoapClient(
        async (_url, _headers, body) => {
            soapBodies.push(body);
            return { body: '<ok/>', status: 200 };
        },
        () => {},
    );
    const requests: Array<{ preservePitch: boolean; sourceUrl: string; speed: number }> = [];
    const createSpeedUrl = async (sourceUrl: string, speed: number, preservePitch: boolean) => {
        requests.push({ preservePitch, sourceUrl, speed });
        return 'http://192.168.1.5:9192/media/transcoded-token';
    };
    const options = { createSpeedUrl };
    const current = {
        command: 'setUri',
        metadata: { mimeType: 'audio/mpeg', title: 'Track' },
        preservePitch: true,
        speed: 1.5,
        url: 'https://jellyfin.local/media/audio/1',
    };
    const next = { ...current, command: 'setNextUri', url: 'https://jellyfin.local/media/audio/2' };
    await executeDlnaCommand(device, 'https://jellyfin.local/media', current, new Map(), options);
    await executeDlnaCommand(device, 'https://jellyfin.local/media', next, new Map(), options);
    assert.deepEqual(
        requests.map(({ preservePitch, sourceUrl, speed }) => ({
            preservePitch,
            sourceUrl,
            speed,
        })),
        [
            {
                preservePitch: true,
                sourceUrl: 'https://jellyfin.local/media/audio/1',
                speed: 1.5,
            },
            {
                preservePitch: true,
                sourceUrl: 'https://jellyfin.local/media/audio/2',
                speed: 1.5,
            },
        ],
    );
    assert.equal(soapBodies.length, 2);
    assert.ok(soapBodies.every((body) => body.includes('transcoded-token')));
    await assert.rejects(
        executeDlnaCommand(
            device,
            'https://jellyfin.local/media',
            { ...current, speed: 2.1 },
            new Map(),
            options,
        ),
        /Invalid speed/,
    );
});

test('rejects invalid command values without calling the renderer', async () => {
    let called = false;
    configureDlnaSoapClient(
        async () => {
            called = true;
            return { body: '<ok/>', status: 200 };
        },
        () => {},
    );

    await assert.rejects(
        executeDlnaCommand(device, 'https://jellyfin.local', {
            command: 'setVolume',
            volume: 101,
        }),
        /Invalid volume/,
    );
    await assert.rejects(
        executeDlnaCommand(device, 'https://jellyfin.local', {
            command: 'makeRequest',
        }),
        /Unsupported command/,
    );
    assert.equal(called, false);
});

test('returns a renderer track ID without exposing its stream URL', async () => {
    configureDlnaSoapClient(
        async (_url, headers) => {
            if (headers.SOAPAction.includes('#GetPositionInfo')) {
                return {
                    body: '<TrackURI>http://192.168.1.20/Audio/track-42/stream?api_key=private</TrackURI><RelTime>00:00:12</RelTime><TrackDuration>00:03:00</TrackDuration>',
                    status: 200,
                };
            }
            if (headers.SOAPAction.includes('#GetTransportInfo')) {
                return {
                    body: '<CurrentTransportState>PLAYING</CurrentTransportState>',
                    status: 200,
                };
            }
            return { body: '<CurrentVolume>42</CurrentVolume>', status: 200 };
        },
        () => {},
    );

    const state = await executeDlnaCommand(device, 'https://jellyfin.local', {
        command: 'getState',
    });
    assert.deepEqual(state, {
        duration: 180,
        nowPlayingItemId: 'track-42',
        position: 12,
        transportState: 'PLAYING',
        volume: 42,
    });
    assert.doesNotMatch(JSON.stringify(state), /192\.168\.1\.20|api_key|private/);
});

test('coordinates only session-discovered group members and controls their volume', async () => {
    const member: DlnaDevice = {
        ...device,
        controlUrl: 'http://192.168.1.21/control',
        id: 'uuid:renderer-2',
        name: 'Member',
    };
    const calls: string[] = [];
    configureDlnaSoapClient(
        async (url, headers, body) => {
            calls.push(`${url} ${headers.SOAPAction} ${body}`);
            return { body: '<ok/>', status: 200 };
        },
        () => {},
    );
    const discovered = new Map([['123e4567-e89b-42d3-a456-426614174000', member]]);
    await executeDlnaCommand(
        device,
        'https://jellyfin.local',
        {
            command: 'addGroupMember',
            memberId: '123e4567-e89b-42d3-a456-426614174000',
        },
        discovered,
    );
    await executeDlnaCommand(
        device,
        'https://jellyfin.local',
        {
            command: 'setGroupMemberVolume',
            memberId: '123e4567-e89b-42d3-a456-426614174000',
            volume: 42,
        },
        discovered,
    );
    assert.match(calls[0], /x-rincon:renderer-1/);
    assert.match(calls[1], /DesiredVolume>42/);
    await assert.rejects(
        executeDlnaCommand(
            device,
            'https://jellyfin.local',
            {
                command: 'setGroupMemberMute',
                memberId: '123e4567-e89b-42d3-a456-426614174001',
                muted: true,
            },
            discovered,
        ),
        /Renderer not found/,
    );
    assert.equal(calls.length, 2);
});
