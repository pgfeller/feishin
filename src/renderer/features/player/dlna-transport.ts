import isElectron from 'is-electron';

import type { DlnaDevice, GroupMember } from './components/dlna/types';

export interface DlnaConnectResult {
    currentDuration: number;
    currentPosition: number;
    currentTransportState: string;
    currentUri: string;
    nextUri: string;
    success: boolean;
    volume: number;
}

export interface DlnaPlayerApi {
    addGroupMember: (device: DlnaDevice) => Promise<{ success: boolean }>;
    cancelSpeedFile: (data: { preservePitch: boolean; speed: number; url: string }) => void;
    checkSpeedFile: (data: {
        preservePitch: boolean;
        speed: number;
        url: string;
    }) => Promise<null | string>;
    clearNextUrl: () => void;
    connect: (device: DlnaDevice) => Promise<DlnaConnectResult>;
    createSpeedProxy: (data: {
        offset: number;
        preservePitch: boolean;
        speed: number;
        url: string;
    }) => Promise<null | string>;
    destroySpeedProxy: () => void;
    disconnect: () => Promise<boolean>;
    disconnectPassive: () => Promise<boolean>;
    discover: () => Promise<DlnaDevice[]>;
    getGroupState: () => Promise<GroupMember[]>;
    getPosition: () => Promise<number>;
    getSpeakerProperties: (deviceId: string) => Promise<null | SpeakerProperties>;
    mute: (muted: boolean) => void;
    pause: () => void;
    play: () => void;
    playUrl: (
        url: string,
        metadata: TrackMetadata,
        options?: { isMuted?: boolean; positionOffset?: number; seekTo?: number },
    ) => void;
    prepareSpeedFile: (data: {
        offset: number;
        preservePitch: boolean;
        speed: number;
        url: string;
    }) => Promise<void>;
    removeGroupMember: (deviceId: string) => Promise<{ success: boolean }>;
    seek: (seconds: number) => void;
    setGroupMemberMute: (deviceId: string, muted: boolean) => void;
    setGroupMemberVolume: (deviceId: string, vol: number) => void;
    setNextUrl: (url: string, metadata: TrackMetadata) => void;
    setRadioMode: (enabled: boolean) => void;
    setSpeakerProperty: (
        deviceId: string,
        property: keyof SpeakerProperties,
        value: boolean | number,
    ) => void;
    stop: () => void;
    volume: (value: number) => void;
}

export interface DlnaPlayerListenerApi {
    rendererCurrentTime: (cb: (event: any, time: number) => void) => () => void;
    rendererDlnaConnectPlayback: (
        cb: (
            event: any,
            info: {
                duration: number;
                nextUri: string;
                position: number;
                transportState: string;
                uri: string;
            },
        ) => void,
    ) => () => void;
    rendererDlnaDiscoveryUpdate: (cb: (event: any, devices: DlnaDevice[]) => void) => () => void;
    rendererDlnaGroupMemberVolume: (
        cb: (event: any, payload: { deviceId: string; volume: number }) => void,
    ) => () => void;
    rendererDlnaGroupState: (cb: (event: any, state: GroupMember[]) => void) => () => void;
    rendererDlnaPrevTrack: (cb: (event: any) => void) => () => void;
    rendererDlnaToast: (
        cb: (event: any, payload: { message: string; type: 'error' | 'info' | 'warning' }) => void,
    ) => () => void;
    rendererDlnaTrackEnded: (
        cb: (event: any, payload?: { gapless?: boolean }) => void,
    ) => () => void;
    rendererDlnaTransportState: (cb: (event: any, state: string) => void) => () => void;
    rendererDlnaVolume: (cb: (event: any, volume: number) => void) => () => void;
    rendererTrackEnded: (cb: (event: any, payload?: { gapless?: boolean }) => void) => () => void;
}

export interface DlnaTransport extends DlnaPlayerApi, DlnaPlayerListenerApi {
    available: boolean;
}

export interface SpeakerProperties {
    bass: number;
    crossfade: boolean;
    ledState: boolean;
    loudness: boolean;
    touchControls: boolean;
    treble: number;
}

export interface TrackMetadata {
    albumArtUrl?: string;
    albumName?: string;
    artistName?: string;
    autoPlay?: boolean;
    duration?: number;
    mimeType?: string;
    title: string;
}

export function createElectronDlnaTransport(
    player: DlnaPlayerApi,
    listener: DlnaPlayerListenerApi,
): DlnaTransport {
    return {
        addGroupMember: (device) => player.addGroupMember(device),
        available: true,
        cancelSpeedFile: (data) => player.cancelSpeedFile(data),
        checkSpeedFile: (data) => player.checkSpeedFile(data),
        clearNextUrl: () => player.clearNextUrl(),
        connect: (device) => player.connect(device),
        createSpeedProxy: (data) => player.createSpeedProxy(data),
        destroySpeedProxy: () => player.destroySpeedProxy(),
        disconnect: () => player.disconnect(),
        disconnectPassive: () => player.disconnectPassive(),
        discover: () => player.discover(),
        getGroupState: () => player.getGroupState(),
        getPosition: () => player.getPosition(),
        getSpeakerProperties: (deviceId) => player.getSpeakerProperties(deviceId),
        mute: (muted) => player.mute(muted),
        pause: () => player.pause(),
        play: () => player.play(),
        playUrl: (url, metadata, options) => player.playUrl(url, metadata, options),
        prepareSpeedFile: (data) => player.prepareSpeedFile(data),
        removeGroupMember: (deviceId) => player.removeGroupMember(deviceId),
        rendererCurrentTime: (cb) => listener.rendererCurrentTime(cb),
        rendererDlnaConnectPlayback: (cb) => listener.rendererDlnaConnectPlayback(cb),
        rendererDlnaDiscoveryUpdate: (cb) => listener.rendererDlnaDiscoveryUpdate(cb),
        rendererDlnaGroupMemberVolume: (cb) => listener.rendererDlnaGroupMemberVolume(cb),
        rendererDlnaGroupState: (cb) => listener.rendererDlnaGroupState(cb),
        rendererDlnaPrevTrack: (cb) => listener.rendererDlnaPrevTrack(cb),
        rendererDlnaToast: (cb) => listener.rendererDlnaToast(cb),
        rendererDlnaTrackEnded: (cb) => listener.rendererDlnaTrackEnded(cb),
        rendererDlnaTransportState: (cb) => listener.rendererDlnaTransportState(cb),
        rendererDlnaVolume: (cb) => listener.rendererDlnaVolume(cb),
        rendererTrackEnded: (cb) => listener.rendererTrackEnded(cb),
        seek: (seconds) => player.seek(seconds),
        setGroupMemberMute: (deviceId, muted) => player.setGroupMemberMute(deviceId, muted),
        setGroupMemberVolume: (deviceId, vol) => player.setGroupMemberVolume(deviceId, vol),
        setNextUrl: (url, metadata) => player.setNextUrl(url, metadata),
        setRadioMode: (enabled) => player.setRadioMode(enabled),
        setSpeakerProperty: (deviceId, property, value) =>
            player.setSpeakerProperty(deviceId, property, value),
        stop: () => player.stop(),
        volume: (value) => player.volume(value),
    };
}

const UNAVAILABLE_ERROR = 'DLNA transport is unavailable';

export function createUnavailableDlnaTransport(): DlnaTransport {
    const reject = (): Promise<never> => Promise.reject(new Error(UNAVAILABLE_ERROR));
    const throwUnavailable = (): never => {
        throw new Error(UNAVAILABLE_ERROR);
    };
    const noopUnsubscribe = (): (() => void) => () => undefined;

    return {
        addGroupMember: reject,
        available: false,
        cancelSpeedFile: throwUnavailable,
        checkSpeedFile: reject,
        clearNextUrl: throwUnavailable,
        connect: reject,
        createSpeedProxy: reject,
        destroySpeedProxy: throwUnavailable,
        disconnect: reject,
        disconnectPassive: reject,
        discover: reject,
        getGroupState: reject,
        getPosition: reject,
        getSpeakerProperties: reject,
        mute: throwUnavailable,
        pause: throwUnavailable,
        play: throwUnavailable,
        playUrl: throwUnavailable,
        prepareSpeedFile: reject,
        removeGroupMember: reject,
        rendererCurrentTime: noopUnsubscribe,
        rendererDlnaConnectPlayback: noopUnsubscribe,
        rendererDlnaDiscoveryUpdate: noopUnsubscribe,
        rendererDlnaGroupMemberVolume: noopUnsubscribe,
        rendererDlnaGroupState: noopUnsubscribe,
        rendererDlnaPrevTrack: noopUnsubscribe,
        rendererDlnaToast: noopUnsubscribe,
        rendererDlnaTrackEnded: noopUnsubscribe,
        rendererDlnaTransportState: noopUnsubscribe,
        rendererDlnaVolume: noopUnsubscribe,
        rendererTrackEnded: noopUnsubscribe,
        seek: throwUnavailable,
        setGroupMemberMute: throwUnavailable,
        setGroupMemberVolume: throwUnavailable,
        setNextUrl: throwUnavailable,
        setRadioMode: throwUnavailable,
        setSpeakerProperty: throwUnavailable,
        stop: throwUnavailable,
        volume: throwUnavailable,
    };
}

export const dlnaTransport: DlnaTransport | null =
    typeof window !== 'undefined' &&
    isElectron() &&
    window.api?.dlnaPlayer &&
    window.api?.dlnaPlayerListener
        ? createElectronDlnaTransport(window.api.dlnaPlayer, window.api.dlnaPlayerListener)
        : null;
