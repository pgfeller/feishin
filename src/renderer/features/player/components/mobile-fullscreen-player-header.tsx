import { memo } from 'react';

import styles from './mobile-fullscreen-player.module.css';

import { DlnaCastButton } from '/@/renderer/features/player/components/dlna-cast-button';
import { SharedFullscreenPlayerSettings } from '/@/renderer/features/player/components/shared-full-screen-player-settings';
import { useFullScreenPlayerStore } from '/@/renderer/store';

export const MobileFullscreenPlayerHeader = memo(() => {
    const { opacity } = useFullScreenPlayerStore();

    return (
        <div
            className={styles.header}
            style={{
                background: `rgb(var(--theme-colors-background-transparent), ${opacity}%)`,
            }}
        >
            <SharedFullscreenPlayerSettings />
            <DlnaCastButton />
        </div>
    );
});

MobileFullscreenPlayerHeader.displayName = 'MobileFullscreenPlayerHeader';
