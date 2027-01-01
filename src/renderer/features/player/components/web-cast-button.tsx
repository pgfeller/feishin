import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { CastDevice } from '../casting/cast-types';

import { useCastStore } from '../casting/cast-store';
import { getCastTransport } from '../casting/cast-transport';

import { useAuthStore, usePlaybackSettings, useSettingsStoreActions } from '/@/renderer/store';
import { logger } from '/@/renderer/utils/logger';
import { ActionIcon } from '/@/shared/components/action-icon/action-icon';
import { Button } from '/@/shared/components/button/button';
import { Group } from '/@/shared/components/group/group';
import { Paper } from '/@/shared/components/paper/paper';
import { Popover } from '/@/shared/components/popover/popover';
import { Spinner } from '/@/shared/components/spinner/spinner';
import { Text } from '/@/shared/components/text/text';
import { PlayerType } from '/@/shared/types/types';

export function WebCastButton() {
    const { t } = useTranslation();
    const { setSettings } = useSettingsStoreActions();
    const settings = usePlaybackSettings();
    const deviceId = useCastStore((state) => state.deviceId);
    const deviceName = useCastStore((state) => state.deviceName);
    const previousPlayerType = useCastStore((state) => state.previousPlayerType);
    const setDevice = useCastStore((state) => state.setDevice);
    const setPreviousPlayerType = useCastStore((state) => state.setPreviousPlayerType);

    const [showPopover, setShowPopover] = useState(false);
    const [devices, setDevices] = useState<CastDevice[]>([]);
    const [isLoading, setIsLoading] = useState(false);
    // Subscribe to server identity so the Jellyfin gate re-evaluates on
    // server switch. The request fn reads the current server per request,
    // so recomputing the transport here is cheap and always fresh.
    useAuthStore((state) => `${state.currentServer?.id ?? ''}:${state.currentServer?.type ?? ''}`);
    const transport = getCastTransport();

    const isConnected = settings.type === PlayerType.DLNA && Boolean(deviceId);

    useEffect(() => {
        if (!showPopover || isConnected || !transport) return;
        let cancelled = false;
        setIsLoading(true);
        transport
            .listDevices()
            .then((found) => {
                if (!cancelled) setDevices(found);
            })
            .catch((error) => {
                if (!cancelled) {
                    logger.warn('Failed to list Jellyfin cast devices', error);
                    setDevices([]);
                }
            })
            .finally(() => {
                if (!cancelled) setIsLoading(false);
            });
        return () => {
            cancelled = true;
        };
    }, [showPopover, isConnected, transport]);

    const handleSelect = useCallback(
        async (device: CastDevice) => {
            if (!transport) return;
            if (settings.type !== PlayerType.DLNA) {
                setPreviousPlayerType(settings.type);
            }
            setDevice(device.id, device.name);
            setSettings({ playback: { ...settings, type: PlayerType.DLNA } });
            setShowPopover(false);
        },
        [settings, setDevice, setPreviousPlayerType, setSettings, transport],
    );

    const handleDisconnect = useCallback(async () => {
        if (!transport || !deviceId) return;
        try {
            await transport.disconnect(deviceId);
        } catch (error) {
            logger.warn('Failed to stop Jellyfin cast device on disconnect', error);
        }
        setDevice(null, '');
        const nextType =
            previousPlayerType && previousPlayerType !== PlayerType.DLNA
                ? (previousPlayerType as PlayerType)
                : PlayerType.WEB;
        setPreviousPlayerType(null);
        setSettings({ playback: { ...settings, type: nextType } });
        setShowPopover(false);
    }, [
        deviceId,
        previousPlayerType,
        setDevice,
        setPreviousPlayerType,
        setSettings,
        settings,
        transport,
    ]);

    if (!transport) return null;

    return (
        <Popover onChange={setShowPopover} opened={showPopover} position="top">
            <Popover.Target>
                <ActionIcon
                    icon="cast"
                    iconProps={{ color: isConnected ? 'primary' : undefined, size: 'lg' }}
                    onClick={(e) => {
                        e.stopPropagation();
                        setShowPopover((opened) => !opened);
                    }}
                    size="sm"
                    tooltip={{
                        label: isConnected
                            ? t('dlna.castingToDevice', { name: deviceName })
                            : t('dlna.castToDevice'),
                        openDelay: 0,
                    }}
                    variant="subtle"
                />
            </Popover.Target>
            <Popover.Dropdown
                onClick={(event) => event.stopPropagation()}
                p="sm"
                style={{ minWidth: 300 }}
            >
                <Paper p="md" radius="md">
                    {isConnected ? (
                        <>
                            <Text fw={600} mb="sm">
                                {t('dlna.castingToDevice', { name: deviceName })}
                            </Text>
                            <Button onClick={() => void handleDisconnect()} variant="default">
                                {t('dlna.disconnect')}
                            </Button>
                        </>
                    ) : (
                        <>
                            <Text fw={600} mb="sm">
                                {t('dlna.devices')}
                            </Text>
                            {isLoading ? (
                                <Group p="sm">
                                    <Spinner size="sm" />
                                    <Text c="dimmed">{t('dlna.searching')}</Text>
                                </Group>
                            ) : devices.length === 0 ? (
                                <>
                                    <Text c="dimmed">{t('dlna.noDevicesFound')}</Text>
                                    <Text c="dimmed" mt="xs" size="sm">
                                        {t('dlna.web.pluginRequired')}
                                    </Text>
                                </>
                            ) : (
                                devices.map((device) => (
                                    <Button
                                        fullWidth
                                        justify="flex-start"
                                        key={device.id}
                                        mb="xs"
                                        onClick={() => void handleSelect(device)}
                                        variant="default"
                                    >
                                        <Text truncate>
                                            {device.name}
                                            {device.client ? ` (${device.client})` : ''}
                                        </Text>
                                    </Button>
                                ))
                            )}
                        </>
                    )}
                </Paper>
            </Popover.Dropdown>
        </Popover>
    );
}
