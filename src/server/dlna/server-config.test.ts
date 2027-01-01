import assert from 'node:assert/strict';
import test from 'node:test';

import { createConfiguredServerResolver } from './server-config.ts';

test('resolves only the operator-configured server URLs', () => {
    const resolveServer = createConfiguredServerResolver([
        'http://jellyfin.local:8096/',
        'https://music.example/jellyfin',
        '',
        'file:///etc/passwd',
    ]);

    assert.deepEqual(resolveServer('http://jellyfin.local:8096', 'user-1'), {
        id: 'http://jellyfin.local:8096/',
        url: 'http://jellyfin.local:8096/',
        userId: 'user-1',
    });
    assert.deepEqual(resolveServer('https://music.example/jellyfin/', 'user-2'), {
        id: 'https://music.example/jellyfin',
        url: 'https://music.example/jellyfin',
        userId: 'user-2',
    });
    assert.equal(resolveServer('http://unconfigured.local', 'user-1'), null);
    assert.equal(resolveServer('http://user:pass@jellyfin.local:8096', 'user-1'), null);
    assert.equal(resolveServer('http://jellyfin.local:8096/?token=secret', 'user-1'), null);
});
