import type { TrackMetadata } from '/@/shared/dlna/soap-client';

import type { DlnaDevice, GroupMember } from '../components/dlna/types';
import type { CastPlaybackState } from './cast-types';

import { CastError } from './cast-types';

import { useAuthStore } from '/@/renderer/store/auth.store';

interface DlnaState {
    duration: number;
    nowPlayingItemId?: string;
    position: number;
    transportState: string;
    volume: number;
}

interface SpeakerProperties {
    bass: null | number;
    crossfade: boolean | null;
    ledState: boolean | null;
    loudness: boolean | null;
    touchControls: boolean | null;
    treble: null | number;
}

let authenticatedServer = '';
let coordinator: DlnaDevice | null = null;
let discoveredDevices = new Map<string, DlnaDevice>();

const endpoint = (path: string) => new URL(path, document.baseURI).toString();

async function command<T>(deviceId: string, name: string, data: object = {}): Promise<T> {
    await ensureSession();
    return request(`/api/dlna/devices/${encodeURIComponent(deviceId)}/command`, {
        command: name,
        ...data,
    });
}

async function ensureSession(): Promise<void> {
    const server = useAuthStore.getState().currentServer;
    if (!server?.userId || !server.credential || server.type !== 'jellyfin') {
        throw new Error('DLNA casting requires an authenticated Jellyfin server');
    }
    const url = server.remoteUrl || server.url;
    const key = `${url}\n${server.userId}\n${server.credential}`;
    if (authenticatedServer === key) return;
    coordinator = null;
    discoveredDevices.clear();
    await request('/api/dlna/session', {
        credential: server.credential,
        serverUrl: url,
        userId: server.userId,
    });
    authenticatedServer = key;
}

async function request<T>(
    path: string,
    body?: unknown,
    method: 'DELETE' | 'GET' | 'POST' = body === undefined ? 'GET' : 'POST',
): Promise<T> {
    const response = await fetch(endpoint(path), {
        body: body === undefined ? undefined : JSON.stringify(body),
        credentials: 'same-origin',
        headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
        method,
    });
    if (!response.ok) {
        const kind =
            response.status === 401
                ? 'unauthorized'
                : response.status === 404
                  ? 'notFound'
                  : response.status === 501
                    ? 'unsupported'
                    : response.status >= 500
                      ? 'network'
                      : 'unknown';
        throw new CastError(`DLNA request failed (${response.status})`, kind, response.status);
    }
    if (response.status === 204) return undefined as T;
    const result = (await response.json()) as { result?: T };
    return ('result' in result ? result.result : result) as T;
}

const discover = async (): Promise<DlnaDevice[]> => {
    await ensureSession();
    const result = await request<{ devices: DlnaDevice[] }>(
        '/api/dlna/devices/discover',
        undefined,
        'POST',
    );
    discoveredDevices = new Map(result.devices.map((device) => [device.id, device]));
    return result.devices;
};

const readState = async (device: DlnaDevice): Promise<DlnaState> => command(device.id, 'getState');

const getGroupState = async (): Promise<GroupMember[]> => {
    if (!coordinator) return [];
    return command<GroupMember[]>(coordinator.id, 'getGroupState');
};

export const webDlnaPlayer = {
    addGroupMember: async (device: DlnaDevice): Promise<{ success: boolean }> => {
        if (!coordinator || !discoveredDevices.has(device.id)) return { success: false };
        await command(coordinator.id, 'addGroupMember', { memberId: device.id });
        return { success: true };
    },
    clearNextUri: (deviceId: string) => command(deviceId, 'clearNextUri'),
    connect: async (device: DlnaDevice) => {
        await ensureSession();
        coordinator = device;
        const state = await readState(device);
        const groupMembers = device.groupMembers?.map((member) => ({
            ...discoveredDevices.get(member.id),
            ...member,
        }));
        return {
            currentDuration: state.duration,
            currentPosition: state.position,
            currentTransportState: state.transportState,
            currentUri: state.nowPlayingItemId ? `dlna-item:${state.nowPlayingItemId}` : '',
            nextUri: '',
            success: true,
            volume: state.volume,
            ...(groupMembers ? { groupMembers } : {}),
        };
    },
    disconnect: async () => {
        if (coordinator) await command(coordinator.id, 'stop').catch(() => undefined);
        coordinator = null;
        await request('/api/dlna/session', undefined, 'DELETE');
        authenticatedServer = '';
        return true;
    },
    disconnectPassive: async () => {
        coordinator = null;
        await request('/api/dlna/session', undefined, 'DELETE');
        authenticatedServer = '';
        return true;
    },
    discover,
    getGroupState,
    getPosition: async () => {
        if (!coordinator) return 0;
        const result = await command<{ position: number }>(coordinator.id, 'getPosition');
        return result.position;
    },
    getSpeakerProperties: async (deviceId: string) =>
        command<SpeakerProperties>(deviceId, 'getSpeakerProperties'),
    getState: async (deviceId: string): Promise<CastPlaybackState> => {
        const state = await command<DlnaState>(deviceId, 'getState');
        return {
            canSeek: true,
            durationSeconds: state.duration,
            isMuted: false,
            isPaused: state.transportState === 'PAUSED_PLAYBACK',
            nowPlayingItemId: state.nowPlayingItemId,
            positionSeconds: state.position,
            transportState: state.transportState,
            volumeLevel: state.volume,
        };
    },
    mute: (deviceId: string, muted: boolean) => command(deviceId, 'setMute', { muted }),
    pause: (deviceId: string) => command(deviceId, 'pause'),
    play: (deviceId: string) => command(deviceId, 'play'),
    removeGroupMember: async (deviceId: string): Promise<{ success: boolean }> => {
        if (!coordinator) return { success: false };
        await command(coordinator.id, 'removeGroupMember', { memberId: deviceId });
        return { success: true };
    },
    seek: (deviceId: string, seconds: number) => command(deviceId, 'seek', { seconds }),
    setGroupMemberMute: (memberId: string, muted: boolean) => {
        if (!coordinator) throw new Error('No DLNA group coordinator is connected');
        return command(coordinator.id, 'setGroupMemberMute', { memberId, muted });
    },
    setGroupMemberVolume: (memberId: string, volume: number) => {
        if (!coordinator) throw new Error('No DLNA group coordinator is connected');
        return command(coordinator.id, 'setGroupMemberVolume', { memberId, volume });
    },
    setNextUri: (
        deviceId: string,
        url: string,
        metadata: TrackMetadata,
        options: { preservePitch: boolean; speed: number } = { preservePitch: true, speed: 1 },
    ) => command(deviceId, 'setNextUri', { ...options, metadata, url }),
    setSpeakerProperty: (
        deviceId: string,
        property: keyof SpeakerProperties,
        value: boolean | number,
    ) => command(deviceId, 'setSpeakerProperty', { property, value }),
    setUri: (
        deviceId: string,
        url: string,
        metadata: TrackMetadata,
        options: { preservePitch: boolean; speed: number } = { preservePitch: true, speed: 1 },
    ) => command(deviceId, 'setUri', { ...options, metadata, url }),
    setVolume: (deviceId: string, volume: number) => command(deviceId, 'setVolume', { volume }),
    stop: (deviceId: string) => command(deviceId, 'stop'),
};
