import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import {
    CastError,
    didControlValueChange,
    didRendererStop,
    isAtTrackEnd,
    isJellyfinServer,
    secondsToTicks,
    ticksToSeconds,
} from './cast-types.ts';
import {
    buildGeneralCommandRequest,
    buildPlayQueueRequest,
    buildPlaystateRequest,
} from './jellyfin-playto.ts';

// Test the core logic functions from jellyfin-cast-player.tsx
describe('core cast player logic', () => {
    beforeEach(() => {
        // Reset mock state before each test
    });

    describe('secondsToTicks / ticksToSeconds', () => {
        it('converts seconds to ticks correctly', () => {
            assert.equal(secondsToTicks(2.5), 25_000_000);
        });

        it('converts ticks to seconds correctly', () => {
            assert.equal(ticksToSeconds(25_000_000), 2.5);
        });

        it('handles null ticks', () => {
            assert.equal(ticksToSeconds(null), 0);
        });
    });

    describe('buildPlayQueueRequest', () => {
        it('builds PlayNow with startIndex and ticks', () => {
            const req = buildPlayQueueRequest('sess-1', ['a', 'b'], 1, 12);
            assert.equal(req.path, 'Sessions/sess-1/Playing');
            assert.equal(req.params?.playCommand, 'PlayNow');
            assert.equal(req.params?.startIndex, 1);
            assert.equal(req.params?.startPositionTicks, 120_000_000);
            assert.deepEqual(req.params?.itemIds, ['a', 'b']);
        });

        it('rejects empty queue', () => {
            assert.throws(() => buildPlayQueueRequest('s', [], 0), CastError);
        });

        it('rejects bad startIndex', () => {
            assert.throws(() => buildPlayQueueRequest('s', ['a'], 1), CastError);
        });
    });

    describe('buildGeneralCommandRequest - SetVolume', () => {
        it('builds SetVolume with the proven Volume argument encoding', () => {
            const req = buildGeneralCommandRequest('s', 'SetVolume', 42);
            assert.equal(req.path, 'Sessions/s/Command/SetVolume');
            assert.deepEqual(JSON.parse(req.params?.args as string), {
                Arguments: { Volume: '42' },
                Name: 'SetVolume',
            });
            // Clamp test
            assert.deepEqual(
                JSON.parse(buildGeneralCommandRequest('s', 'SetVolume', 150).params?.args as string)
                    .Arguments,
                { Volume: '100' },
            );
        });
    });

    describe('isJellyfinServer', () => {
        it('only gates in Jellyfin servers', () => {
            assert.equal(isJellyfinServer({ type: 'jellyfin' }), true);
            assert.equal(isJellyfinServer({ type: 'navidrome' }), false);
            assert.equal(isJellyfinServer(null), false);
            assert.equal(isJellyfinServer({}), false);
        });
    });

    describe('didRendererStop', () => {
        it('detects only a transition from active playback to stopped', () => {
            assert.equal(didRendererStop('PLAYING', 'STOPPED'), true);
            assert.equal(didRendererStop('TRANSITIONING', 'STOPPED'), true);
            assert.equal(didRendererStop('PAUSED_PLAYBACK', 'STOPPED'), false);
            assert.equal(didRendererStop(undefined, 'STOPPED'), false);
            assert.equal(didRendererStop('PLAYING', 'PAUSED_PLAYBACK'), false);
        });
    });

    describe('didControlValueChange', () => {
        it('treats the first observed value as a baseline, not a command', () => {
            assert.equal(didControlValueChange(null, 30), false);
            assert.equal(didControlValueChange(undefined, false), false);
            assert.equal(didControlValueChange(30, 45, true), false);
            assert.equal(didControlValueChange(false, true, true), false);
        });

        it('returns true only when an observed control value changes', () => {
            assert.equal(didControlValueChange(30, 30), false);
            assert.equal(didControlValueChange(false, false), false);
            assert.equal(didControlValueChange(30, 45), true);
            assert.equal(didControlValueChange(false, true), true);
        });
    });

    describe('isAtTrackEnd', () => {
        it('requires a valid duration and a position within the end tolerance', () => {
            assert.equal(isAtTrackEnd(58.5, 60), true);
            assert.equal(isAtTrackEnd(58, 60), false);
            assert.equal(isAtTrackEnd(0, 0), false);
        });
    });

    describe('buildPlaystateRequest - Seek', () => {
        it('builds seek with ticks', () => {
            const req = buildPlaystateRequest('s', 'Seek', 5);
            assert.equal(req.path, 'Sessions/s/Playing/Seek');
            assert.equal(req.params?.seekPositionTicks, 50_000_000);
        });
    });
});
