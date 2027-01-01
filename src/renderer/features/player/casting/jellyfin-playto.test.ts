import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { CastError, secondsToTicks, ticksToSeconds } from './cast-types.ts';
import {
    buildGeneralCommandRequest,
    buildPlayQueueRequest,
    buildPlaystateRequest,
    createJellyfinPlayToTransport,
    isDlnaSession,
    mapSessionToDevice,
    mapSessionToState,
} from './jellyfin-playto.ts';

const dlnaSession = {
    Client: 'DLNA',
    DeviceId: 'dev-1',
    DeviceName: 'Living Room',
    DeviceType: 'Audio',
    Id: 'sess-1',
    NowPlayingItem: { Id: 'item-1' },
    PlayState: {
        CanSeek: true,
        IsMuted: false,
        IsPaused: false,
        PositionTicks: 30_000_000,
        VolumeLevel: 42,
    },
    SupportsMediaControl: true,
    UserId: 'user-1',
};

describe('session mapping', () => {
    it('recognises DLNA sessions only', () => {
        assert.equal(isDlnaSession(dlnaSession), true);
        assert.equal(isDlnaSession({ Client: 'Feishin', Id: 'x' }), false);
        assert.equal(isDlnaSession({ Client: 'DLNA' }), false);
        assert.equal(
            isDlnaSession({ Client: 'DLNA', Id: 'x', SupportsMediaControl: false }),
            false,
        );
    });
    it('maps device and state', () => {
        assert.deepEqual(mapSessionToDevice(dlnaSession), {
            client: 'DLNA',
            deviceId: 'dev-1',
            deviceType: 'Audio',
            id: 'sess-1',
            name: 'Living Room',
        });
        assert.deepEqual(mapSessionToState(dlnaSession), {
            canSeek: true,
            isMuted: false,
            isPaused: false,
            nowPlayingItemId: 'item-1',
            positionSeconds: 3,
            volumeLevel: 42,
        });
    });
    it('converts ticks', () => {
        assert.equal(secondsToTicks(2.5), 25_000_000);
        assert.equal(ticksToSeconds(25_000_000), 2.5);
        assert.equal(ticksToSeconds(null), 0);
    });
});

describe('request builders', () => {
    it('builds PlayNow with startIndex and ticks', () => {
        const req = buildPlayQueueRequest('sess-1', ['a', 'b'], 1, 12);
        assert.equal(req.path, 'Sessions/sess-1/Playing');
        assert.equal(req.params?.playCommand, 'PlayNow');
        assert.equal(req.params?.startIndex, 1);
        assert.equal(req.params?.startPositionTicks, 120_000_000);
        assert.deepEqual(req.params?.itemIds, ['a', 'b']);
    });
    it('rejects empty queue and bad startIndex', () => {
        assert.throws(() => buildPlayQueueRequest('s', [], 0), CastError);
        assert.throws(() => buildPlayQueueRequest('s', ['a'], 1), CastError);
    });
    it('builds SetVolume with the proven Volume argument encoding', () => {
        const req = buildGeneralCommandRequest('s', 'SetVolume', 42);
        assert.equal(req.path, 'Sessions/s/Command/SetVolume');
        assert.deepEqual(JSON.parse(req.params?.args as string), {
            Arguments: { Volume: '42' },
            Name: 'SetVolume',
        });
        assert.deepEqual(
            JSON.parse(buildGeneralCommandRequest('s', 'SetVolume', 150).params?.args as string)
                .Arguments,
            { Volume: '100' },
        );
    });

    it('builds seek with ticks', () => {
        const req = buildPlaystateRequest('s', 'Seek', 5);
        assert.equal(req.path, 'Sessions/s/Playing/Seek');
        assert.equal(req.params?.seekPositionTicks, 50_000_000);
    });
});

describe('transport', () => {
    const fake = (handler: (req: any) => any) => {
        const calls: any[] = [];
        return {
            calls,
            request: async (req: any) => {
                calls.push(req);
                return handler(req);
            },
        };
    };

    it('lists only DLNA devices', async () => {
        const { calls, request } = fake(() => ({
            data: [dlnaSession, { Client: 'Feishin', DeviceName: 'Web', Id: 'sess-2' }],
            status: 200,
        }));
        const devices = await createJellyfinPlayToTransport(request).listDevices();
        assert.equal(devices.length, 1);
        assert.equal(devices[0].id, 'sess-1');
        assert.equal(calls[0].path, 'Sessions');
    });

    it('sends play/pause/stop/next/previous/seek commands', async () => {
        const { calls, request } = fake(() => ({ data: null, status: 204 }));
        const t = createJellyfinPlayToTransport(request);
        await t.play('s');
        await t.pause('s');
        await t.stop('s');
        await t.next('s');
        await t.previous('s');
        await t.seek('s', 10);
        assert.deepEqual(
            calls.map((c) => c.path),
            [
                'Sessions/s/Playing/Unpause',
                'Sessions/s/Playing/Pause',
                'Sessions/s/Playing/Stop',
                'Sessions/s/Playing/NextTrack',
                'Sessions/s/Playing/PreviousTrack',
                'Sessions/s/Playing/Seek',
            ],
        );
    });

    it('maps getState from the matching session without an activity filter', async () => {
        const { calls, request } = fake(() => ({ data: [dlnaSession], status: 200 }));
        const state = await createJellyfinPlayToTransport(request).getState('sess-1');
        assert.equal(state.positionSeconds, 3);
        // DLNA sessions have a stale LastActivityDate, so activeWithinSeconds
        // would filter the target out of the poll.
        assert.equal(calls[0].params, undefined);
        await assert.rejects(
            () => createJellyfinPlayToTransport(request).getState('missing'),
            (e: any) => e instanceof CastError && e.kind === 'notFound',
        );
    });

    it('translates HTTP failures', async () => {
        const { request } = fake(() => ({ data: null, status: 403 }));
        await assert.rejects(
            () => createJellyfinPlayToTransport(request).stop('s'),
            (e: any) => e instanceof CastError && e.kind === 'unauthorized',
        );
        const failing = createJellyfinPlayToTransport(async () => {
            throw new Error('boom');
        });
        await assert.rejects(
            () => failing.stop('s'),
            (e: any) => e instanceof CastError && e.kind === 'network',
        );
    });
});
