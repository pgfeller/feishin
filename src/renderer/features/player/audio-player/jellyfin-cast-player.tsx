import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import { useCastStore } from '../casting/cast-store';
import { getCastTransport } from '../casting/cast-transport';
import { CastError } from '../casting/cast-types';
import { findPlayIndexForItemId, getPlayOrder } from '../casting/queue-order';

import {
    useAuthStore,
    usePlayerActions,
    usePlayerData,
    usePlayerMuted,
    usePlayerStoreBase,
    usePlayerVolume,
} from '/@/renderer/store';
import { subscribePlayerProgress, usePlayerProgress } from '/@/renderer/store/timestamp.store';
import { logger } from '/@/renderer/utils/logger';
import { toast } from '/@/shared/components/toast/toast';
import { PlayerStatus } from '/@/shared/types/types';

const POLL_INTERVAL_MS = 2000;
const SEEK_TOLERANCE_SECONDS = 1.5;

export function JellyfinCastPlayer() {
    const { t } = useTranslation();
    const deviceId = useCastStore((state) => state.deviceId);
    const { currentSong, status } = usePlayerData();
    const { mediaPause, mediaPlayByIndex, setTimestamp } = usePlayerActions();
    const isMuted = usePlayerMuted();
    const volume = usePlayerVolume();
    const timestamp = usePlayerProgress();

    // Subscribe to server identity so the Jellyfin gate re-evaluates on
    // server switch. The request fn reads the current server per request,
    // so recomputing the transport here is cheap and always fresh.
    useAuthStore((state) => `${state.currentServer?.id ?? ''}:${state.currentServer?.type ?? ''}`);
    const transport = getCastTransport();

    const lastSentQueueKeyRef = useRef<string>('');
    const lastStatusRef = useRef(status);
    const lastVolumeRef = useRef<string>('');
    const lastReportedPositionRef = useRef(0);
    const canSeekRef = useRef(true);
    const currentSongIdRef = useRef(currentSong?.id);
    currentSongIdRef.current = currentSong?.id;

    const runCommand = async (label: string, fn: () => Promise<void>) => {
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
    }, [deviceId]);

    useEffect(() => {
        const previousStatus = lastStatusRef.current;
        lastStatusRef.current = status;
        if (!transport || !deviceId) return;

        if (status === PlayerStatus.PLAYING && currentSong) {
            // Resume with Unpause only if a queue was already sent to this
            // device; otherwise fall through and send PlayNow.
            if (previousStatus === PlayerStatus.PAUSED && lastSentQueueKeyRef.current !== '') {
                void runCommand('play', () => transport.play(deviceId));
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
            const queueKey = `${currentSong._uniqueId}:${previousStatus === PlayerStatus.PLAYING ? 'track' : 'status'}`;
            if (lastSentQueueKeyRef.current === queueKey) return;
            lastSentQueueKeyRef.current = queueKey;
            void runCommand('playQueue', () =>
                transport.playQueue(
                    deviceId,
                    order.map((song) => song.id),
                    startIndex,
                    timestamp,
                ),
            );
        } else if (status === PlayerStatus.PAUSED && previousStatus === PlayerStatus.PLAYING) {
            void runCommand('pause', () => transport.pause(deviceId));
        } else if (status === PlayerStatus.STOPPED && previousStatus !== PlayerStatus.STOPPED) {
            void runCommand('stop', () => transport.stop(deviceId));
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [status, currentSong, deviceId, transport]);

    useEffect(() => {
        if (!transport || !deviceId) return;
        const volumeKey = isMuted ? 'muted' : String(volume);
        if (lastVolumeRef.current === volumeKey) return;
        lastVolumeRef.current = volumeKey;
        void runCommand('setVolume', () => transport.setVolume(deviceId, isMuted ? 0 : volume));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [volume, isMuted, deviceId, transport]);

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
            void runCommand('seek', () => transport.seek(deviceId, nextTimestamp));
        });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [deviceId, transport]);

    useEffect(() => {
        if (!transport || !deviceId) return;
        let cancelled = false;
        const poll = async () => {
            try {
                const state = await transport.getState(deviceId);
                if (cancelled) return;
                canSeekRef.current = state.canSeek;
                lastReportedPositionRef.current = state.positionSeconds;
                setTimestamp(state.positionSeconds);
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
    }, [deviceId, transport]);

    return null;
}
