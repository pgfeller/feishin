import axios from 'axios';

import type { CastTransport } from './cast-types';

import { isJellyfinServer } from './cast-types';
import { CastRequest, CastRequestFn, createJellyfinPlayToTransport } from './jellyfin-playto';

import { createAuthHeader } from '/@/renderer/api/jellyfin/jellyfin-api';
import { useAuthStore } from '/@/renderer/store';
import { getServerUrl } from '/@/renderer/utils/normalize-server-url';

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

// The request fn resolves `currentServer` on every request, so a transport
// built once stays valid across server switches. Only the Jellyfin gate is
// evaluated here; callers must re-derive on server identity change.
export const getCastTransport = (): CastTransport | null => {
    if (!isJellyfinServer(useAuthStore.getState().currentServer)) return null;
    return createJellyfinPlayToTransport(createDefaultRequestFn());
};
