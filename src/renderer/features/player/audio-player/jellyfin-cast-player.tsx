import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import { useCastStore } from '../casting/cast-store';
import { getCastTransport } from '../casting/cast-transport';
import { CastError } from '../casting/cast-types';

import {
    usePlayerActions,
    usePlayerData,
    usePlayerMuted,
    usePlayerStoreBase,
    usePlayerVolume,
} from '/@/renderer/store';
import { subscribePlayerProgress, usePlayerProgress } from '/@/renderer/store/timestamp.store';
import { logger } from '/@/renderer/utils/logger';
import { toast } from '/@/shared/components/toast/toast';
import { QueueSong } from '/@/shared/types/domain-types';
import { PlayerShuffle, PlayerStatus } from '/@/shared/types/types';

const POLL_INTERVAL_MS = 2000;
const SEEK_TOLERANCE_SECONDS = 1.5;

const getPlayOrder = (): QueueSong[] => {
    const state = usePlayerStoreBase.getState();
    const songs = state.queue.songs;
    const defaultOrder = state.queue.default
        .map((id) => songs[id])
        .filter((song): song is QueueSong => Boolean(song));
    if (state.player.shuffle === PlayerShuffle.TRACK && state.queue.shuffled.length > 0) {
        const shuffledOrder = state.queue.shuffled
            .map((index) => defaultOrder[index])
            .filter((song): song is QueueSong => Boolean(song));
        if (shuffledOrder.length === defaultOrder.length) return shuffledOrder;
    }
    return defaultOrder;
};

export function JellyfinCastPlayer() {
    const { t } = useTranslation();
    const deviceId = useCastStore((state) => state.deviceId);
    const { currentSong, status } = usePlayerData();
    const { mediaPause, mediaPlayByIndex, setTimestamp } = usePlayerActions();
    const isMuted = usePlayerMuted();
    const volume = usePlayerVolume();
    const timestamp = usePlayerProgress();

    const transportRef = useRef<ReturnType<typeof getCastTransport>>(undefined);
    if (transportRef.current === undefined) {
        transportRef.current = getCastTransport();
    }
    const transport = transportRef.current;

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
            const order = getPlayOrder();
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
                    const defaultOrder = state2.queue.default
                        .map((id) => state2.queue.songs[id])
                        .filter((song): song is QueueSong => Boolean(song));
                    const target = defaultOrder.find(
                        (song) =>
                            song.id === state.nowPlayingItemId &&
                            song._uniqueId !== currentSongIdRef.current,
                    );
                    if (target) {
                        // Status is already PLAYING, so the queue effect would
                        // key this as a track change; pre-mark it sent.
                        lastSentQueueKeyRef.current = `${target._uniqueId}:track`;
                        mediaPlayByIndex(defaultOrder.indexOf(target));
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
