import type { DlnaDevice, TrackMetadata } from '../../shared/dlna/soap-client.ts';

import {
    becomeCoordinatorOfStandaloneGroup,
    clearNextAVTransportURI,
    getBass,
    getButtonLockState,
    getCrossfadeMode,
    getLEDState,
    getLoudness,
    getMediaInfo,
    getPositionInfo,
    getRinconId,
    getTransportInfo,
    getTreble,
    getVolume,
    getZoneGroupState,
    joinGroup,
    pause,
    play,
    seek,
    setAVTransportURI,
    setBass,
    setButtonLockState,
    setCrossfadeMode,
    setLEDState,
    setLoudness,
    setMute,
    setNextAVTransportURI,
    setTreble,
    setVolume,
    stop,
} from '../../shared/dlna/soap-client.ts';

export class DlnaCommandError extends Error {
    readonly kind: 'invalid' | 'unsupported';

    constructor(message: string, kind: 'invalid' | 'unsupported') {
        super(message);
        this.kind = kind;
    }
}

export function allowedMediaUrl(value: unknown, serverUrl: string): string {
    if (typeof value !== 'string' || value.length > 8192) {
        throw new DlnaCommandError('Invalid media URL', 'invalid');
    }
    try {
        const base = new URL(serverUrl);
        const url = new URL(value);
        const basePath = base.pathname.replace(/\/+$/, '') || '/';
        const withinBase =
            basePath === '/' ||
            url.pathname === basePath ||
            url.pathname.startsWith(`${basePath}/`);
        if (
            !['http:', 'https:'].includes(url.protocol) ||
            url.origin !== base.origin ||
            !withinBase ||
            url.username ||
            url.password ||
            url.hash
        ) {
            throw new Error();
        }
        return url.href;
    } catch {
        throw new DlnaCommandError('Media URL must belong to the configured server', 'invalid');
    }
}

export async function executeDlnaCommand(
    device: DlnaDevice,
    serverUrl: string,
    input: unknown,
    discoveredDevices: Map<string, DlnaDevice> = new Map(),
    {
        cancelSpeed,
        createMediaUrl,
        createSpeedUrl,
    }: {
        cancelSpeed?: () => void;
        createMediaUrl?: (sourceUrl: string) => string;
        createSpeedUrl?: (
            sourceUrl: string,
            speed: number,
            preservePitch: boolean,
        ) => Promise<string>;
    } = {},
): Promise<unknown> {
    if (!isRecord(input) || typeof input.command !== 'string') {
        throw new DlnaCommandError('Invalid command', 'invalid');
    }

    switch (input.command) {
        case 'addGroupMember': {
            const member = discoveredDevices.get(validDeviceId(input.memberId));
            if (!member) throw new DlnaCommandError('Renderer not found', 'invalid');
            await joinGroup(member, device);
            return {};
        }
        case 'clearNextUri':
            await clearNextAVTransportURI(device);
            return {};
        case 'getGroupState': {
            const topology = await getZoneGroupState(device);
            const groups = topology.match(/<ZoneGroup\b[^>]*>[\s\S]*?<\/ZoneGroup>/g) ?? [];
            const group = groups.find((item) =>
                new RegExp(`\\bCoordinator="${escapeRegExp(getRinconId(device))}"`).test(item),
            );
            if (!group) return [];
            const ids = [...group.matchAll(/<ZoneGroupMember\b[^>]*\bUUID="([^"]+)"/g)].map(
                (match) => `uuid:${match[1]}`,
            );
            return Promise.all(
                ids.flatMap((id) => {
                    const entry = [...discoveredDevices].find(([, value]) => value.id === id);
                    if (!entry) return [];
                    const [opaqueId, member] = entry;
                    return [
                        getVolume(member).then((volume) => ({
                            device: { id: opaqueId, name: member.name },
                            isCoordinator: id === device.id,
                            volume,
                        })),
                    ];
                }),
            );
        }
        case 'getMediaState': {
            const [position, transportState, media] = await Promise.all([
                getPositionInfo(device),
                getTransportInfo(device),
                getMediaInfo(device),
            ]);
            return {
                duration: position.duration,
                hasNext: Boolean(media.nextUri),
                isPlaying: ['PLAYING', 'TRANSITIONING'].includes(transportState),
                position: position.position,
                transportState,
            };
        }
        case 'getPosition':
            return { position: (await getPositionInfo(device)).position };
        case 'getSpeakerProperties': {
            const [bass, treble, loudness, crossfade, ledState, touchControls] = await Promise.all([
                getBass(device).catch(() => null),
                getTreble(device).catch(() => null),
                getLoudness(device).catch(() => null),
                getCrossfadeMode(device).catch(() => null),
                getLEDState(device).catch(() => null),
                getButtonLockState(device).catch(() => null),
            ]);
            return { bass, crossfade, ledState, loudness, touchControls, treble };
        }
        case 'getState': {
            const [position, transportState, volume] = await Promise.all([
                getPositionInfo(device),
                getTransportInfo(device),
                getVolume(device),
            ]);
            return {
                duration: position.duration,
                nowPlayingItemId: mediaItemId(position.trackUri),
                position: position.position,
                transportState,
                volume,
            };
        }
        case 'pause':
            await pause(device);
            return {};
        case 'play':
            await play(device);
            return {};
        case 'removeGroupMember': {
            const member = discoveredDevices.get(validDeviceId(input.memberId));
            if (!member || member.id === device.id) {
                throw new DlnaCommandError('Invalid group member', 'invalid');
            }
            await becomeCoordinatorOfStandaloneGroup(member);
            return {};
        }
        case 'seek':
            await seek(device, finiteRange(input.seconds, 0, 7 * 24 * 60 * 60, 'seconds'));
            return {};
        case 'setGroupMemberMute':
        case 'setGroupMemberVolume': {
            const member = discoveredDevices.get(validDeviceId(input.memberId));
            if (!member) throw new DlnaCommandError('Renderer not found', 'invalid');
            if (input.command === 'setGroupMemberVolume') {
                await setVolume(member, finiteRange(input.volume, 0, 100, 'volume'));
            } else {
                if (typeof input.muted !== 'boolean') {
                    throw new DlnaCommandError('Invalid mute value', 'invalid');
                }
                await setMute(member, input.muted);
            }
            return {};
        }
        case 'setMute':
            if (typeof input.muted !== 'boolean') {
                throw new DlnaCommandError('Invalid mute value', 'invalid');
            }
            await setMute(device, input.muted);
            return {};
        case 'setSpeakerProperty': {
            if (typeof input.property !== 'string') {
                throw new DlnaCommandError('Invalid speaker property', 'invalid');
            }
            if (input.property === 'bass' || input.property === 'treble') {
                const value = finiteRange(input.value, -10, 10, input.property);
                if (input.property === 'bass') await setBass(device, value);
                else await setTreble(device, value);
                return {};
            }
            if (
                ['crossfade', 'ledState', 'loudness', 'touchControls'].includes(input.property) &&
                typeof input.value === 'boolean'
            ) {
                switch (input.property) {
                    case 'crossfade':
                        await setCrossfadeMode(device, input.value);
                        break;
                    case 'ledState':
                        await setLEDState(device, input.value);
                        break;
                    case 'loudness':
                        await setLoudness(device, input.value);
                        break;
                    case 'touchControls':
                        await setButtonLockState(device, input.value);
                        break;
                }
                return {};
            }
            throw new DlnaCommandError('Invalid speaker property value', 'invalid');
        }
        case 'setNextUri': {
            const sourceUrl = allowedMediaUrl(input.url, serverUrl);
            const metadata = parseMetadata(input.metadata, serverUrl);
            const { preservePitch, speed } = parsePlaybackSpeed(input);
            const url = await resolvePlaybackUrl({
                cancelSpeed,
                createMediaUrl,
                createSpeedUrl,
                preservePitch,
                sourceUrl,
                speed,
            });
            await setNextAVTransportURI(device, url, metadata);
            return {};
        }
        case 'setUri': {
            const sourceUrl = allowedMediaUrl(input.url, serverUrl);
            const metadata = parseMetadata(input.metadata, serverUrl);
            const { preservePitch, speed } = parsePlaybackSpeed(input);
            const url = await resolvePlaybackUrl({
                cancelSpeed,
                createMediaUrl,
                createSpeedUrl,
                preservePitch,
                sourceUrl,
                speed,
            });
            await setAVTransportURI(device, url, metadata);
            return {};
        }
        case 'setVolume':
            await setVolume(device, finiteRange(input.volume, 0, 100, 'volume'));
            return {};
        case 'stop':
            cancelSpeed?.();
            await stop(device);
            return {};
        default:
            throw new DlnaCommandError('Unsupported command', 'unsupported');
    }
}

function escapeRegExp(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function finiteRange(value: unknown, min: number, max: number, label: string): number {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
        throw new DlnaCommandError(`Invalid ${label}`, 'invalid');
    }
    return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function mediaItemId(trackUri: string): string | undefined {
    try {
        return /\/Audio\/([^/]+)\//i.exec(new URL(trackUri).pathname)?.[1];
    } catch {
        return undefined;
    }
}

function parseMetadata(value: unknown, serverUrl: string): TrackMetadata {
    if (!isRecord(value) || typeof value.title !== 'string' || value.title.length > 512) {
        throw new DlnaCommandError('Invalid track metadata', 'invalid');
    }
    const metadata: TrackMetadata = { title: value.title };
    for (const key of ['albumName', 'artistName'] as const) {
        const item = value[key];
        if (item !== undefined) {
            if (typeof item !== 'string' || item.length > 512) {
                throw new DlnaCommandError('Invalid track metadata', 'invalid');
            }
            metadata[key] = item;
        }
    }
    if (value.albumArtUrl !== undefined) {
        if (typeof value.albumArtUrl !== 'string') {
            throw new DlnaCommandError('Invalid album art URL', 'invalid');
        }
        metadata.albumArtUrl = value.albumArtUrl
            ? allowedMediaUrl(value.albumArtUrl, serverUrl)
            : '';
    }
    if (value.mimeType !== undefined) {
        if (
            typeof value.mimeType !== 'string' ||
            !/^audio\/[a-z0-9.+-]{1,64}$/i.test(value.mimeType)
        ) {
            throw new DlnaCommandError('Invalid media type', 'invalid');
        }
        metadata.mimeType = value.mimeType;
    }
    if (value.duration !== undefined) {
        metadata.duration = finiteRange(value.duration, 0, 7 * 24 * 60 * 60, 'duration');
    }
    if (value.autoPlay !== undefined) {
        if (typeof value.autoPlay !== 'boolean') {
            throw new DlnaCommandError('Invalid autoplay value', 'invalid');
        }
        metadata.autoPlay = value.autoPlay;
    }
    return metadata;
}

function parsePlaybackSpeed(input: Record<string, unknown>): {
    preservePitch: boolean;
    speed: number;
} {
    const speed = input.speed === undefined ? 1 : finiteRange(input.speed, 0.5, 2, 'speed');
    const preservePitch = input.preservePitch ?? true;
    if (typeof preservePitch !== 'boolean') {
        throw new DlnaCommandError('Invalid pitch preservation setting', 'invalid');
    }
    return { preservePitch, speed };
}

async function resolvePlaybackUrl({
    cancelSpeed,
    createMediaUrl,
    createSpeedUrl,
    preservePitch,
    sourceUrl,
    speed,
}: {
    cancelSpeed?: () => void;
    createMediaUrl?: (sourceUrl: string) => string;
    createSpeedUrl?: (sourceUrl: string, speed: number, preservePitch: boolean) => Promise<string>;
    preservePitch: boolean;
    sourceUrl: string;
    speed: number;
}): Promise<string> {
    if (speed === 1) {
        cancelSpeed?.();
        return createMediaUrl?.(sourceUrl) ?? sourceUrl;
    }
    if (!createSpeedUrl) {
        throw new DlnaCommandError('Playback speed is not configured', 'unsupported');
    }
    return createSpeedUrl(sourceUrl, speed, preservePitch);
}

function validDeviceId(value: unknown): string {
    if (typeof value !== 'string' || !/^[0-9a-f-]{36}$/.test(value)) {
        throw new DlnaCommandError('Invalid renderer ID', 'invalid');
    }
    return value;
}
