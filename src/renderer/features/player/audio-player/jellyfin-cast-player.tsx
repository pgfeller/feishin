import type { QueueSong } from '/@/shared/types/domain-types';

import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import { useCastStore } from '../casting/cast-store';
import {
    CastError,
    didControlValueChange,
    didRendererStop,
    isAtTrackEnd,
} from '../casting/cast-types';
import { webDlnaPlayer } from '../casting/dlna-http-adapter';
import { findPlayIndexForItemId, getNextPlayIndex, getPlayOrder } from '../casting/queue-order';

import { api } from '/@/renderer/api';
import { getSongUrl } from '/@/renderer/features/player/audio-player/hooks/use-stream-url';
import {
    useAuthStore,
    usePlaybackSettings,
    usePlayerActions,
    usePlayerData,
    usePlayerMuted,
    usePlayerStoreBase,
    usePlayerVolume,
} from '/@/renderer/store';
import { subscribePlayerProgress, usePlayerProgress } from '/@/renderer/store/timestamp.store';
import { logger } from '/@/renderer/utils/logger';
import { toast } from '/@/shared/components/toast/toast';
import { LibraryItem } from '/@/shared/types/domain-types';
import { PlayerStatus } from '/@/shared/types/types';

const POLL_INTERVAL_MS = 2000;
const SEEK_TOLERANCE_SECONDS = 1.5;
const MIME_TYPES: Record<string, string> = {
    aac: 'audio/aac',
    flac: 'audio/flac',
    m4a: 'audio/mp4',
    mp3: 'audio/mpeg',
    mp4: 'audio/mp4',
    ogg: 'audio/ogg',
    opus: 'audio/ogg; codecs=opus',
    wav: 'audio/wav',
};

export function JellyfinCastPlayer() {
    const { t } = useTranslation();
    const deviceId = useCastStore((state) => state.deviceId);
    const { currentSong, status } = usePlayerData();
    const { preservePitch, transcode } = usePlaybackSettings();
    const { mediaAutoNext, mediaPause, mediaPlayByIndex, setTimestamp } = usePlayerActions();
    const isMuted = usePlayerMuted();
    const volume = usePlayerVolume();
    const timestamp = usePlayerProgress();
    const speed = usePlayerStoreBase((state) => state.player.speed || 1);

    // Re-render when the authenticated server changes so the DLNA adapter
    // can bind its session to the new server.
    useAuthStore((state) => `${state.currentServer?.id ?? ''}:${state.currentServer?.type ?? ''}`);
    const transport = webDlnaPlayer;
    const queueVersion = usePlayerStoreBase((state) =>
        JSON.stringify({
            default: state.queue.default,
            repeat: state.player.repeat,
            shuffle: state.player.shuffle,
            shuffled: state.queue.shuffled,
        }),
    );

    const lastSentQueueKeyRef = useRef<string>('');
    const queueGenerationRef = useRef(0);
    const currentPlayCommandRef = useRef<Promise<void>>(Promise.resolve());
    const nextUriCommandRef = useRef<Promise<void>>(Promise.resolve());
    const lastStatusRef = useRef(status);
    const lastRemoteTransportStateRef = useRef<string | undefined>(undefined);
    const lastVolumeRef = useRef<null | number>(null);
    const lastVolumeDeviceIdRef = useRef<null | string>(null);
    const lastMuteRef = useRef<boolean | undefined>(undefined);
    const lastMuteDeviceIdRef = useRef<null | string>(null);
    const lastReportedPositionRef = useRef(0);
    const canSeekRef = useRef(true);
    const currentSongIdRef = useRef(currentSong?.id);
    currentSongIdRef.current = currentSong?.id;
    const currentSongUniqueIdRef = useRef(currentSong?._uniqueId);
    currentSongUniqueIdRef.current = currentSong?._uniqueId;

    const runCommand = async (label: string, fn: () => Promise<unknown>) => {
        if (!transport || !deviceId) return;
        try {
            await fn();
        } catch (error) {
            if (error instanceof CastError && error.kind === 'unsupported') {
                logger.warn(`Jellyfin cast ${label} is not supported by this renderer`, error);
                toast.warn?.({ message: t('dlna.web.unsupportedOperation', { operation: label }) });
            } else if (error instanceof CastError && error.kind === 'unauthorized') {
                logger.error(`Jellyfin cast ${label} rejected: not authorized`, error);
                toast.error({ message: t('dlna.web.unauthorized') });
            } else {
                logger.error(`Jellyfin cast ${label} failed`, error);
            }
        }
    };

    useEffect(() => {
        lastSentQueueKeyRef.current = '';
        lastRemoteTransportStateRef.current = undefined;
        lastVolumeRef.current = null;
        lastMuteRef.current = undefined;
        queueGenerationRef.current += 1;
    }, [deviceId]);

    useEffect(() => {
        const previousStatus = lastStatusRef.current;
        lastStatusRef.current = status;
        if (!transport || !deviceId) return;

        if (status === PlayerStatus.PLAYING && currentSong) {
            // Resume with Unpause only if a queue was already sent to this
            // device; otherwise fall through and send PlayNow.
            if (previousStatus === PlayerStatus.PAUSED && lastSentQueueKeyRef.current !== '') {
                const playCommand = runCommand('play', () => transport.play(deviceId));
                currentPlayCommandRef.current = playCommand;
                void playCommand;
                return;
            }
            const order = getPlayOrder({
                default: usePlayerStoreBase.getState().queue.default,
                shuffle: usePlayerStoreBase.getState().player.shuffle,
                shuffled: usePlayerStoreBase.getState().queue.shuffled,
                songs: usePlayerStoreBase.getState().queue.songs,
            });
            const startIndex = order.findIndex((song) => song._uniqueId === currentSong._uniqueId);
            if (startIndex === -1) return;
            const queueKey = `${currentSong._uniqueId}:${previousStatus === PlayerStatus.PLAYING ? 'track' : 'status'}:${speed}:${preservePitch}`;
            if (lastSentQueueKeyRef.current === queueKey) return;
            lastSentQueueKeyRef.current = queueKey;
            const generation = ++queueGenerationRef.current;
            const playCommand = runCommand('playQueue', async () => {
                const queueSongs = usePlayerStoreBase.getState().queue.songs;
                const current = queueSongs[order[startIndex]._uniqueId];
                if (!current) throw new Error('Current DLNA queue item is unavailable');
                const currentTrack = await getDlnaTrack(current, transcode);
                if (generation !== queueGenerationRef.current) return;
                await transport.setUri(deviceId, currentTrack.url, currentTrack.metadata, {
                    preservePitch,
                    speed,
                });
                await transport.play(deviceId);
                if (timestamp > 0) {
                    await new Promise((resolve) => setTimeout(resolve, 500));
                    if (generation !== queueGenerationRef.current) return;
                    await transport.seek(deviceId, timestamp / speed);
                }
            });
            currentPlayCommandRef.current = playCommand;
            void playCommand;
        } else if (status === PlayerStatus.PAUSED && previousStatus === PlayerStatus.PLAYING) {
            void runCommand('pause', () => transport.pause(deviceId));
        } else if (status === PlayerStatus.STOPPED && previousStatus !== PlayerStatus.STOPPED) {
            void runCommand('stop', () => transport.stop(deviceId));
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [status, currentSong, deviceId, transport, transcode, speed, preservePitch]);

    useEffect(() => {
        if (!transport || !deviceId || status !== PlayerStatus.PLAYING || !currentSong) return;
        let cancelled = false;
        const generation = queueGenerationRef.current;
        const updateNextUri = async () => {
            await currentPlayCommandRef.current;
            await new Promise((resolve) => setTimeout(resolve, 1000));
            if (cancelled || generation !== queueGenerationRef.current) return;

            const state = usePlayerStoreBase.getState();
            const order = getPlayOrder({
                default: state.queue.default,
                shuffle: state.player.shuffle,
                shuffled: state.queue.shuffled,
                songs: state.queue.songs,
            });
            const currentIndex = order.findIndex(
                (song) => song._uniqueId === currentSong._uniqueId,
            );
            const nextIndex =
                currentIndex === -1
                    ? -1
                    : getNextPlayIndex(currentIndex, order.length, state.player.repeat);
            const next =
                nextIndex === -1 ? undefined : state.queue.songs[order[nextIndex]._uniqueId];
            if (!next) {
                await transport.clearNextUri(deviceId);
                return;
            }

            const nextTrack = await getDlnaTrack(next, transcode);
            if (cancelled || generation !== queueGenerationRef.current) return;
            await transport.setNextUri(deviceId, nextTrack.url, nextTrack.metadata, {
                preservePitch,
                speed,
            });
        };
        const nextUriCommand = nextUriCommandRef.current.then(() =>
            runCommand('updateNextUri', updateNextUri),
        );
        nextUriCommandRef.current = nextUriCommand;
        void nextUriCommand;
        return () => {
            cancelled = true;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [currentSong, deviceId, queueVersion, status, transcode, transport, speed, preservePitch]);

    useEffect(() => {
        if (!transport) return;
        if (!deviceId) {
            lastVolumeRef.current = volume;
            lastVolumeDeviceIdRef.current = null;
            return;
        }
        const shouldSend = didControlValueChange(
            lastVolumeRef.current,
            volume,
            lastVolumeDeviceIdRef.current !== deviceId,
        );
        lastVolumeDeviceIdRef.current = deviceId;
        lastVolumeRef.current = volume;
        if (!shouldSend) return;
        void runCommand('setVolume', () => transport.setVolume(deviceId, volume));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [volume, deviceId, transport]);

    useEffect(() => {
        if (!transport) return;
        if (!deviceId) {
            lastMuteRef.current = isMuted;
            lastMuteDeviceIdRef.current = null;
            return;
        }
        const shouldSend = didControlValueChange(
            lastMuteRef.current,
            isMuted,
            lastMuteDeviceIdRef.current !== deviceId,
        );
        lastMuteDeviceIdRef.current = deviceId;
        lastMuteRef.current = isMuted;
        if (!shouldSend) return;
        void runCommand('mute', () => transport.mute(deviceId, isMuted));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isMuted, deviceId, transport]);

    useEffect(() => {
        if (!transport || !deviceId) return;
        return subscribePlayerProgress(({ timestamp: nextTimestamp }) => {
            if (usePlayerStoreBase.getState().player.status !== PlayerStatus.PLAYING) return;
            if (
                Math.abs(nextTimestamp - lastReportedPositionRef.current) <= SEEK_TOLERANCE_SECONDS
            ) {
                return;
            }
            if (!canSeekRef.current) {
                logger.warn('Jellyfin cast seek requested but renderer cannot seek');
                toast.warn?.({
                    message: t('dlna.web.unsupportedOperation', { operation: 'Seek' }),
                });
                return;
            }
            lastReportedPositionRef.current = nextTimestamp;
            void runCommand('seek', () => transport.seek(deviceId, nextTimestamp / speed));
        });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [deviceId, transport, speed]);

    useEffect(() => {
        if (!transport || !deviceId) return;
        let cancelled = false;
        const poll = async () => {
            try {
                const state = await transport.getState(deviceId);
                if (cancelled) return;
                const previousRemoteState = lastRemoteTransportStateRef.current;
                lastRemoteTransportStateRef.current = state.transportState;
                canSeekRef.current = state.canSeek;
                const sourcePositionSeconds = state.positionSeconds * speed;
                const sourceDurationSeconds = (state.durationSeconds ?? 0) * speed;
                lastReportedPositionRef.current = sourcePositionSeconds;
                setTimestamp(sourcePositionSeconds);
                if (
                    didRendererStop(previousRemoteState, state.transportState) &&
                    usePlayerStoreBase.getState().player.status === PlayerStatus.PLAYING
                ) {
                    if (isAtTrackEnd(sourcePositionSeconds, sourceDurationSeconds)) {
                        const nextPlayerData = mediaAutoNext();
                        const repeatedSong = nextPlayerData.currentSong;
                        if (
                            repeatedSong?._uniqueId === currentSongUniqueIdRef.current &&
                            nextPlayerData.status === PlayerStatus.PLAYING &&
                            repeatedSong
                        ) {
                            const generation = ++queueGenerationRef.current;
                            void runCommand('repeatTrack', async () => {
                                const track = await getDlnaTrack(repeatedSong, transcode);
                                if (generation !== queueGenerationRef.current) return;
                                await transport.setUri(deviceId, track.url, track.metadata, {
                                    preservePitch,
                                    speed,
                                });
                                await transport.play(deviceId);
                                await new Promise((resolve) => setTimeout(resolve, 1000));
                                if (generation !== queueGenerationRef.current) return;
                                await transport.setNextUri(deviceId, track.url, track.metadata, {
                                    preservePitch,
                                    speed,
                                });
                            });
                        }
                    } else {
                        mediaPause();
                    }
                }
                if (
                    state.isPaused &&
                    usePlayerStoreBase.getState().player.status === PlayerStatus.PLAYING
                ) {
                    mediaPause();
                }
                if (state.nowPlayingItemId && state.nowPlayingItemId !== currentSongIdRef.current) {
                    const state2 = usePlayerStoreBase.getState();
                    const order = getPlayOrder({
                        default: state2.queue.default,
                        shuffle: state2.player.shuffle,
                        shuffled: state2.queue.shuffled,
                        songs: state2.queue.songs,
                    });
                    const playIndex = findPlayIndexForItemId(
                        order,
                        state.nowPlayingItemId,
                        currentSongIdRef.current,
                    );
                    if (playIndex !== -1) {
                        // Status is already PLAYING, so the queue effect would
                        // key this as a track change; pre-mark it sent.
                        lastSentQueueKeyRef.current = `${order[playIndex]._uniqueId}:track`;
                        mediaPlayByIndex(playIndex);
                    }
                }
            } catch (error) {
                if (!cancelled) logger.warn('Jellyfin cast state poll failed', error);
            }
        };
        const interval = setInterval(() => void poll(), POLL_INTERVAL_MS);
        return () => {
            cancelled = true;
            clearInterval(interval);
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [
        currentSong,
        deviceId,
        mediaAutoNext,
        mediaPause,
        preservePitch,
        speed,
        transcode,
        transport,
    ]);

    return null;
}

async function getDlnaTrack(
    song: QueueSong,
    transcode: ReturnType<typeof usePlaybackSettings>['transcode'],
) {
    const audio = song as QueueSong & { contentType?: null | string; suffix?: null | string };
    const isUnsupportedCodec =
        audio.suffix?.toLowerCase() === 'ogg' ||
        audio.suffix?.toLowerCase() === 'opus' ||
        audio.contentType?.toLowerCase().includes('ogg') ||
        audio.contentType?.toLowerCase().includes('opus');
    const config = isUnsupportedCodec ? { ...transcode, enabled: true, format: 'mp3' } : transcode;
    const url = await getSongUrl(song, config, undefined, true);
    if (!url) throw new Error(`Could not create a DLNA stream for "${song.name}"`);

    let albumArtUrl: string | undefined;
    try {
        albumArtUrl =
            api.controller.getImageUrl({
                apiClientProps: { serverId: song._serverId },
                query: {
                    id: song.albumId || song.id,
                    itemType: LibraryItem.ALBUM,
                    size: 600,
                },
            }) || undefined;
    } catch {
        // Album art is optional for renderer playback.
    }

    return {
        metadata: {
            albumArtUrl,
            albumName: song.album || undefined,
            artistName: song.artistName || song.artists?.[0]?.name || undefined,
            duration: song.duration ? song.duration / 1000 : undefined,
            mimeType: isUnsupportedCodec
                ? 'audio/mpeg'
                : audio.contentType?.startsWith('audio/')
                  ? audio.contentType.split(';')[0]
                  : MIME_TYPES[audio.suffix?.toLowerCase() ?? ''] || 'audio/mpeg',
            title: song.name,
        },
        url,
    };
}
