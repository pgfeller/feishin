import { create } from 'zustand';

interface CastState {
    deviceId: null | string;
    deviceName: string;
    previousPlayerType: null | string;
    setDevice: (deviceId: null | string, deviceName?: string) => void;
    setPreviousPlayerType: (type: null | string) => void;
}

export const useCastStore = create<CastState>()((set) => ({
    deviceId: null,
    deviceName: '',
    previousPlayerType: null,
    setDevice: (deviceId, deviceName = '') => set({ deviceId, deviceName }),
    setPreviousPlayerType: (previousPlayerType) => set({ previousPlayerType }),
}));

export const useCastDeviceId = () => useCastStore((state) => state.deviceId);
