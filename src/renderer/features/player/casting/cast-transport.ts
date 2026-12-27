import axios from 'axios';

import type { CastTransport } from './cast-types';

import { CastRequest, CastRequestFn, createJellyfinPlayToTransport } from './jellyfin-playto';

import { createAuthHeader } from '/@/renderer/api/jellyfin/jellyfin-api';
import { useAuthStore } from '/@/renderer/store';
import { getServerUrl } from '/@/renderer/utils/normalize-server-url';
import { ServerType } from '/@/shared/types/domain-types';

export const createDefaultRequestFn = (): CastRequestFn => async (req: CastRequest) => {
    const server = useAuthStore.getState().currentServer;
    if (!server) throw new Error('No server selected');
    const baseUrl = getServerUrl(server);
    if (!baseUrl) throw new Error('No server URL');
    const res = await axios.request({
        data: req.data,
        headers: {
            'Content-Type': 'application/json',
            ...(server.credential
                ? { Authorization: createAuthHeader().concat(`, Token="${server.credential}"`) }
                : { Authorization: createAuthHeader() }),
        },
        method: req.method,
        params: req.params,
        url: `${baseUrl}/${req.path}`,
    });
    return { data: res.data, status: res.status };
};

export const getCastTransport = (): CastTransport | null => {
    const server = useAuthStore.getState().currentServer;
    if (!server || server.type !== ServerType.JELLYFIN) return null;
    return createJellyfinPlayToTransport(createDefaultRequestFn());
};
