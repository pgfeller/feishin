export interface QueueOrderState {
    default: string[];
    shuffle: string;
    shuffled: number[];
    songs: Record<string, QueueSongLike>;
}

// Dependency-free so node --test can import it. `shuffle` is compared
// against PlayerShuffle.TRACK (value 'track'); `songs` values only need the
// fields used below.
export interface QueueSongLike {
    _uniqueId: string;
    id: string;
}

/**
 * Index into `order` of the song with `itemId` that is not the current song,
 * or -1 when the renderer is already on that song or it is not queued.
 * `order` must be the play order (see getPlayOrder).
 */
export function findPlayIndexForItemId(
    order: QueueSongLike[],
    itemId: string,
    currentUniqueId: string | undefined,
): number {
    return order.findIndex((song) => song.id === itemId && song._uniqueId !== currentUniqueId);
}

export function getNextPlayIndex(index: number, length: number, repeat: string): number {
    if (length <= 0 || index < 0 || index >= length) return -1;
    if (repeat === 'one') return index;
    if (index + 1 < length) return index + 1;
    return repeat === 'all' ? 0 : -1;
}

/**
 * Play order for the current queue. When shuffle is on, `shuffled` holds
 * indexes into the default order. Mirrors the order `mediaPlayByIndex`
 * indexes into (`getQueueOrder().items`).
 */
export function getPlayOrder(state: QueueOrderState): QueueSongLike[] {
    const defaultOrder = state.default
        .map((id) => state.songs[id])
        .filter((song): song is QueueSongLike => Boolean(song));
    if (state.shuffle === 'track' && state.shuffled.length > 0) {
        const shuffledOrder = state.shuffled
            .map((index) => defaultOrder[index])
            .filter((song): song is QueueSongLike => Boolean(song));
        if (shuffledOrder.length === defaultOrder.length) return shuffledOrder;
    }
    return defaultOrder;
}
