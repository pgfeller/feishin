export interface CastDevice {
    client?: string;
    /** Jellyfin device id, when reported. */
    deviceId?: string;
    deviceType?: string;
    /** Jellyfin session id; the only handle the browser needs. */
    id: string;
    name: string;
}

export type CastErrorKind = 'network' | 'notFound' | 'unauthorized' | 'unknown' | 'unsupported';

export interface CastPlaybackState {
    canSeek: boolean;
    durationSeconds?: number;
    isMuted: boolean;
    isPaused: boolean;
    /** Jellyfin item id of the track the renderer reports as playing. */
    nowPlayingItemId?: string;
    positionSeconds: number;
    transportState?: string;
    volumeLevel?: number;
}

export interface CastTransport {
    disconnect(deviceId: string): Promise<void>;
    getState(deviceId: string): Promise<CastPlaybackState>;
    listDevices(): Promise<CastDevice[]>;
    mute(deviceId: string, muted: boolean): Promise<void>;
    next(deviceId: string): Promise<void>;
    pause(deviceId: string): Promise<void>;
    play(deviceId: string): Promise<void>;
    playQueue(
        deviceId: string,
        itemIds: string[],
        startIndex: number,
        startPositionSeconds?: number,
    ): Promise<void>;
    previous(deviceId: string): Promise<void>;
    seek(deviceId: string, seconds: number): Promise<void>;
    setVolume(deviceId: string, volume: number): Promise<void>;
    stop(deviceId: string): Promise<void>;
}

/** Minimal Jellyfin session shape used by the PlayTo mapping. */
export interface JellyfinSession {
    Client?: string;
    DeviceId?: string;
    DeviceName?: string;
    DeviceType?: string;
    Id?: string;
    NowPlayingItem?: { Id?: string };
    PlayState?: {
        CanSeek?: boolean;
        IsMuted?: boolean;
        IsPaused?: boolean;
        PositionTicks?: null | number;
        VolumeLevel?: null | number;
    };
    SupportsMediaControl?: boolean;
    UserId?: string;
}

export class CastError extends Error {
    readonly kind: CastErrorKind;
    readonly status?: number;

    constructor(message: string, kind: CastErrorKind, status?: number) {
        super(message);
        this.name = 'CastError';
        this.kind = kind;
        this.status = status;
    }
}

export const TICKS_PER_SECOND = 10_000_000;

export const secondsToTicks = (seconds: number): number =>
    Math.max(0, Math.round(seconds * TICKS_PER_SECOND));

export const ticksToSeconds = (ticks?: null | number): number =>
    ticks ? Math.max(0, ticks / TICKS_PER_SECOND) : 0;

export const didControlValueChange = (
    previous: boolean | null | number | undefined,
    current: boolean | number,
    isNewDevice = false,
): boolean =>
    !isNewDevice && previous !== null && previous !== undefined && !Object.is(previous, current);

export const didRendererStop = (previous?: string, current?: string): boolean =>
    (previous === 'PLAYING' || previous === 'TRANSITIONING') && current === 'STOPPED';

export const isAtTrackEnd = (positionSeconds: number, durationSeconds: number): boolean =>
    durationSeconds > 0 && positionSeconds >= durationSeconds - 1.5;

/** Web DLNA casting is only available against Jellyfin. */
export const isJellyfinServer = (server: null | { type?: string }): boolean =>
    server?.type === 'jellyfin';
