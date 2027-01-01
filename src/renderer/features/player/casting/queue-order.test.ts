import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { findPlayIndexForItemId, getNextPlayIndex, getPlayOrder } from './queue-order.ts';

const songs = {
    a: { _uniqueId: 'a-1', id: 'a' },
    b: { _uniqueId: 'b-1', id: 'b' },
    c: { _uniqueId: 'c-1', id: 'c' },
};

describe('getPlayOrder', () => {
    it('returns default order when shuffle is off', () => {
        const order = getPlayOrder({
            default: ['a', 'b', 'c'],
            shuffle: 'none',
            shuffled: [],
            songs,
        });
        assert.deepEqual(
            order.map((s) => s.id),
            ['a', 'b', 'c'],
        );
    });

    it('returns shuffled order when shuffle is track', () => {
        const order = getPlayOrder({
            default: ['a', 'b', 'c'],
            shuffle: 'track',
            shuffled: [2, 0, 1],
            songs,
        });
        assert.deepEqual(
            order.map((s) => s.id),
            ['c', 'a', 'b'],
        );
    });

    it('falls back to default order for incomplete shuffle', () => {
        const order = getPlayOrder({
            default: ['a', 'b', 'c'],
            shuffle: 'track',
            shuffled: [1],
            songs,
        });
        assert.deepEqual(
            order.map((s) => s.id),
            ['a', 'b', 'c'],
        );
    });
});

describe('findPlayIndexForItemId', () => {
    const order = getPlayOrder({
        default: ['a', 'b', 'c'],
        shuffle: 'track',
        shuffled: [2, 0, 1],
        songs,
    });

    describe('getNextPlayIndex', () => {
        it('follows queue order and wraps only when repeat-all is enabled', () => {
            assert.equal(getNextPlayIndex(0, 3, 'none'), 1);
            assert.equal(getNextPlayIndex(2, 3, 'none'), -1);
            assert.equal(getNextPlayIndex(2, 3, 'all'), 0);
            assert.equal(getNextPlayIndex(1, 3, 'one'), 1);
            assert.equal(getNextPlayIndex(-1, 3, 'all'), -1);
            assert.equal(getNextPlayIndex(0, 0, 'all'), -1);
        });
    });

    it('resolves the play-order index under shuffle', () => {
        assert.equal(findPlayIndexForItemId(order, 'a', 'c-1'), 1);
        assert.equal(findPlayIndexForItemId(order, 'b', 'c-1'), 2);
    });

    it('returns -1 for the current song and unknown ids', () => {
        assert.equal(findPlayIndexForItemId(order, 'c', 'c-1'), -1);
        assert.equal(findPlayIndexForItemId(order, 'missing', 'c-1'), -1);
    });
});
