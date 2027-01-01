import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { getRestorableLocalVolume } from './previous-playback.ts';

describe('getRestorableLocalVolume', () => {
    it('does not restore local volume while a DLNA renderer is connected', () => {
        assert.equal(getRestorableLocalVolume(35, true), undefined);
        assert.equal(getRestorableLocalVolume(0, true), undefined);
    });

    it('returns the saved local volume only when disconnected', () => {
        assert.equal(getRestorableLocalVolume(35, false), 35);
        assert.equal(getRestorableLocalVolume(0, false), 0);
        assert.equal(getRestorableLocalVolume(undefined, false), undefined);
    });
});
