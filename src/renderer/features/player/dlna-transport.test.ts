import { describe, expect, it, vi } from 'vitest';

import type { DlnaPlayerApi, DlnaPlayerListenerApi } from './dlna-transport';

import {
    createElectronDlnaTransport,
    createUnavailableDlnaTransport,
    dlnaTransport,
} from './dlna-transport';

const device = {
    controlUrl: 'http://renderer:1400/ctl',
    id: 'device-1',
    location: 'http://renderer:1400/desc.xml',
    name: 'Living Room',
    renderingControlUrl: 'http://renderer:1400/rc',
};

function mockListener(overrides: Partial<DlnaPlayerListenerApi> = {}): DlnaPlayerListenerApi {
    const subscribe = vi.fn().mockReturnValue(vi.fn());
    return {
        rendererCurrentTime: subscribe,
        rendererDlnaConnectPlayback: subscribe,
        rendererDlnaDiscoveryUpdate: subscribe,
        rendererDlnaGroupMemberVolume: subscribe,
        rendererDlnaGroupState: subscribe,
        rendererDlnaPrevTrack: subscribe,
        rendererDlnaToast: subscribe,
        rendererDlnaTrackEnded: subscribe,
        rendererDlnaTransportState: subscribe,
        rendererDlnaVolume: subscribe,
        rendererTrackEnded: subscribe,
        ...overrides,
    } as unknown as DlnaPlayerListenerApi;
}

function mockPlayer(overrides: Partial<DlnaPlayerApi> = {}): DlnaPlayerApi {
    return {
        addGroupMember: vi.fn().mockResolvedValue({ success: true }),
        cancelSpeedFile: vi.fn(),
        checkSpeedFile: vi.fn().mockResolvedValue(null),
        clearNextUrl: vi.fn(),
        connect: vi.fn().mockResolvedValue({
            currentDuration: 0,
            currentPosition: 0,
            currentTransportState: 'STOPPED',
            currentUri: '',
            nextUri: '',
            success: true,
            volume: 50,
        }),
        createSpeedProxy: vi.fn().mockResolvedValue(null),
        destroySpeedProxy: vi.fn(),
        disconnect: vi.fn().mockResolvedValue(true),
        disconnectPassive: vi.fn().mockResolvedValue(true),
        discover: vi.fn().mockResolvedValue([device]),
        getGroupState: vi.fn().mockResolvedValue([]),
        getPosition: vi.fn().mockResolvedValue(0),
        getSpeakerProperties: vi.fn().mockResolvedValue(null),
        mute: vi.fn(),
        pause: vi.fn(),
        play: vi.fn(),
        playUrl: vi.fn(),
        prepareSpeedFile: vi.fn().mockResolvedValue(undefined),
        removeGroupMember: vi.fn().mockResolvedValue({ success: true }),
        seek: vi.fn(),
        setGroupMemberMute: vi.fn(),
        setGroupMemberVolume: vi.fn(),
        setNextUrl: vi.fn(),
        setRadioMode: vi.fn(),
        setSpeakerProperty: vi.fn(),
        stop: vi.fn(),
        volume: vi.fn(),
        ...overrides,
    };
}

describe('createElectronDlnaTransport', () => {
    it('is available and delegates player calls', async () => {
        const player = mockPlayer();
        const transport = createElectronDlnaTransport(player, mockListener());

        expect(transport.available).toBe(true);
        await expect(transport.discover()).resolves.toEqual([device]);
        expect(player.discover).toHaveBeenCalledTimes(1);

        transport.playUrl('http://x/track.mp3', { title: 'Track' }, { seekTo: 3 });
        expect(player.playUrl).toHaveBeenCalledWith(
            'http://x/track.mp3',
            { title: 'Track' },
            { seekTo: 3 },
        );
        transport.volume(42);
        expect(player.volume).toHaveBeenCalledWith(42);
    });

    it('propagates errors from the underlying player', async () => {
        const failure = new Error('ipc failed');
        const player = mockPlayer({ connect: vi.fn().mockRejectedValue(failure) });
        const transport = createElectronDlnaTransport(player, mockListener());

        await expect(transport.connect(device)).rejects.toBe(failure);
    });

    it('subscribes and returns the underlying unsubscribe', () => {
        const unsubscribe = vi.fn();
        const handler = vi.fn();
        const listener = mockListener({
            rendererDlnaVolume: vi.fn().mockReturnValue(unsubscribe),
        });
        const transport = createElectronDlnaTransport(mockPlayer(), listener);

        const returned = transport.rendererDlnaVolume(handler);
        expect(listener.rendererDlnaVolume).toHaveBeenCalledWith(handler);
        returned();
        expect(unsubscribe).toHaveBeenCalledTimes(1);
    });
});

describe('createUnavailableDlnaTransport', () => {
    it('reports unavailable, rejects async calls, and throws on void calls', async () => {
        const transport = createUnavailableDlnaTransport();

        expect(transport.available).toBe(false);
        await expect(transport.discover()).rejects.toThrow('DLNA transport is unavailable');
        await expect(transport.getPosition()).rejects.toThrow('DLNA transport is unavailable');
        expect(() => transport.play()).toThrow('DLNA transport is unavailable');
        expect(() => transport.volume(10)).toThrow('DLNA transport is unavailable');
    });

    it('listener subscriptions are no-ops returning a safe unsubscribe', () => {
        const transport = createUnavailableDlnaTransport();
        const handler = vi.fn();
        expect(() => transport.rendererDlnaVolume(handler)).not.toThrow();
        expect(() => transport.rendererDlnaVolume(handler)()).not.toThrow();
        expect(handler).not.toHaveBeenCalled();
    });
});

describe('dlnaTransport singleton', () => {
    it('is null outside Electron', () => {
        expect(dlnaTransport).toBeNull();
    });
});
