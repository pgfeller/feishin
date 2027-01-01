import type { DlnaServer } from './auth.ts';

const normalizeServerUrl = (value: string): null | string => {
    try {
        const url = new URL(value);
        if (
            !['http:', 'https:'].includes(url.protocol) ||
            url.username ||
            url.password ||
            url.search ||
            url.hash
        ) {
            return null;
        }
        url.pathname = url.pathname.replace(/\/+$/, '') || '/';
        return url.href;
    } catch {
        return null;
    }
};

export const createConfiguredServerResolver = (configuredUrls: string[]) => {
    const allowed = new Set(
        configuredUrls.map(normalizeServerUrl).filter((url): url is string => url !== null),
    );

    return (serverUrl: string, userId: string): DlnaServer | null => {
        const url = normalizeServerUrl(serverUrl);
        if (!url || !allowed.has(url) || !userId || userId.length > 256) return null;
        return { id: url, url, userId };
    };
};
