export function getRestorableLocalVolume(
    previousLocalVolume: number | undefined,
    hasActiveDlnaConnection: boolean,
): number | undefined {
    return hasActiveDlnaConnection ? undefined : previousLocalVolume;
}
