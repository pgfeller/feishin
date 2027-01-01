import type {
    CastDevice,
    CastPlaybackState,
    CastTransport,
    JellyfinSession,
} from './cast-types.ts';

import { CastError, secondsToTicks, ticksToSeconds } from './cast-types.ts';

export interface CastRequest {
    data?: unknown;
    method: 'GET' | 'POST';
    params?: Record<string, number | string | string[] | undefined>;
    path: string;
}

export type CastRequestFn = (request: CastRequest) => Promise<CastResponse>;

export interface CastResponse {
    data: any;
    status: number;
}

/**
 * Jellyfin's DLNA plugin registers renderers as sessions whose Client is
 * "DLNA". DeviceType varies by renderer, so Client is the discriminator.
 * controllableByUserId is not user-scoped for user-less DLNA sessions, so
 * this client-side filter is the only isolation: exclude sessions that
 * explicitly report they do not support media control.
 */
export const isDlnaSession = (session: JellyfinSession): boolean =>
    (session.Client ?? '').toLowerCase().includes('dlna') &&
    session.SupportsMediaControl !== false &&
    typeof session.Id === 'string' &&
    session.Id.length > 0;

export const mapSessionToDevice = (session: JellyfinSession): CastDevice => ({
    client: session.Client,
    deviceId: session.DeviceId,
    deviceType: session.DeviceType,
    id: session.Id ?? '',
    name: session.DeviceName || session.Client || 'DLNA device',
});

export const mapSessionToState = (session: JellyfinSession): CastPlaybackState => ({
    canSeek: session.PlayState?.CanSeek ?? false,
    isMuted: session.PlayState?.IsMuted ?? false,
    isPaused: session.PlayState?.IsPaused ?? false,
    nowPlayingItemId: session.NowPlayingItem?.Id,
    positionSeconds: ticksToSeconds(session.PlayState?.PositionTicks),
    volumeLevel: session.PlayState?.VolumeLevel ?? undefined,
});

export const buildPlayQueueRequest = (
    deviceId: string,
    itemIds: string[],
    startIndex: number,
    startPositionSeconds = 0,
): CastRequest => {
    if (itemIds.length === 0) {
        throw new CastError('Cannot play an empty queue', 'unsupported');
    }
    if (startIndex < 0 || startIndex >= itemIds.length) {
        throw new CastError(`startIndex ${startIndex} out of range`, 'unsupported');
    }
    return {
        method: 'POST',
        params: {
            itemIds,
            playCommand: 'PlayNow',
            startIndex,
            ...(startPositionSeconds > 0
                ? { startPositionTicks: secondsToTicks(startPositionSeconds) }
                : {}),
        },
        path: `Sessions/${encodeURIComponent(deviceId)}/Playing`,
    };
};

export const buildPlaystateRequest = (
    deviceId: string,
    command: 'NextTrack' | 'Pause' | 'PreviousTrack' | 'Seek' | 'Stop' | 'Unpause',
    seekSeconds?: number,
): CastRequest => ({
    method: 'POST',
    params: seekSeconds !== undefined ? { seekPositionTicks: secondsToTicks(seekSeconds) } : {},
    path: `Sessions/${encodeURIComponent(deviceId)}/Playing/${command}`,
});

const clampVolume = (volume: number): number => Math.min(100, Math.max(0, Math.round(volume)));

export const buildGeneralCommandRequest = (
    deviceId: string,
    command: 'Mute' | 'SetVolume' | 'Unmute',
    volume?: number,
): CastRequest => ({
    method: 'POST',
    params:
        command === 'SetVolume'
            ? {
                  args: JSON.stringify({
                      Arguments: { Volume: String(clampVolume(volume ?? 0)) },
                      Name: 'SetVolume',
                  }),
              }
            : {},
    path: `Sessions/${encodeURIComponent(deviceId)}/Command/${command}`,
});

export const toCastError = (error: unknown): CastError => {
    if (error instanceof CastError) return error;
    const status = (error as { response?: { status?: number } })?.response?.status;
    if (status === 401 || status === 403) {
        return new CastError('Jellyfin rejected the cast request', 'unauthorized', status);
    }
    if (status === 404) return new CastError('Cast device not found', 'notFound', status);
    if (status === 400 || status === 405 || status === 501) {
        return new CastError(
            'Cast operation is not supported by this device',
            'unsupported',
            status,
        );
    }
    if (status) return new CastError(`Cast request failed (HTTP ${status})`, 'unknown', status);
    return new CastError('Cast request failed', 'network');
};

const isSuccess = (status: number): boolean => status >= 200 && status < 300;

export const createJellyfinPlayToTransport = (request: CastRequestFn): CastTransport => {
    const send = async (req: CastRequest): Promise<void> => {
        let res: CastResponse;
        try {
            res = await request(req);
        } catch (e) {
            throw toCastError(e);
        }
        if (!isSuccess(res.status)) throw toCastError({ response: { status: res.status } });
    };

    const findSession = async (deviceId: string): Promise<JellyfinSession> => {
        // No activeWithinSeconds filter: DLNA sessions carry a stale
        // LastActivityDate and would be filtered out of the poll.
        const res = await request({ method: 'GET', path: 'Sessions' }).catch((e) => {
            throw toCastError(e);
        });
        if (!isSuccess(res.status)) throw toCastError({ response: { status: res.status } });
        const sessions = (Array.isArray(res.data) ? res.data : []) as JellyfinSession[];
        const session = sessions.find((s) => s.Id === deviceId);
        if (!session) throw new CastError('Cast device not found', 'notFound');
        return session;
    };

    return {
        disconnect: async (deviceId) => {
            await send(buildPlaystateRequest(deviceId, 'Stop'));
        },
        getState: async (deviceId) => mapSessionToState(await findSession(deviceId)),
        listDevices: async () => {
            const res = await request({ method: 'GET', path: 'Sessions' }).catch((e) => {
                throw toCastError(e);
            });
            if (!isSuccess(res.status)) throw toCastError({ response: { status: res.status } });
            const sessions = (Array.isArray(res.data) ? res.data : []) as JellyfinSession[];
            return sessions.filter(isDlnaSession).map(mapSessionToDevice);
        },
        mute: async (deviceId, muted) =>
            send(buildGeneralCommandRequest(deviceId, muted ? 'Mute' : 'Unmute')),
        next: async (deviceId) => send(buildPlaystateRequest(deviceId, 'NextTrack')),
        pause: async (deviceId) => send(buildPlaystateRequest(deviceId, 'Pause')),
        play: async (deviceId) => send(buildPlaystateRequest(deviceId, 'Unpause')),
        playQueue: async (deviceId, itemIds, startIndex, startPositionSeconds) =>
            send(buildPlayQueueRequest(deviceId, itemIds, startIndex, startPositionSeconds)),
        previous: async (deviceId) => send(buildPlaystateRequest(deviceId, 'PreviousTrack')),
        seek: async (deviceId, seconds) => send(buildPlaystateRequest(deviceId, 'Seek', seconds)),
        setVolume: async (deviceId, volume) =>
            send(buildGeneralCommandRequest(deviceId, 'SetVolume', volume)),
        stop: async (deviceId) => send(buildPlaystateRequest(deviceId, 'Stop')),
    };
};
