/**
 * Reorder a pinned item within the pinned subset of `items` while preserving
 * all non-pinned items in their original relative positions.
 *
 * @param {Array} items Full history list.
 * @param {string|number} fromId Identifier of the pinned item to move.
 * @param {number} toIndex Target 0-based index within the pinned subset.
 * @param {(item: unknown) => string|number} [getId] Optional ID accessor.
 * @returns {{ items: Array, changed: boolean }} Updated list and whether order changed.
 */
export function reorderPinnedItems(items, fromId, toIndex, getId = item => item.id) {
    if (!Array.isArray(items) || fromId === null || fromId === undefined || fromId === '' || !Number.isInteger(toIndex))
        return { items: Array.isArray(items) ? items.slice() : [], changed: false };

    const pinnedSlots = [];
    const pinnedItems = [];
    for (let i = 0; i < items.length; i++) {
        if (items[i].pinned) {
            pinnedSlots.push(i);
            pinnedItems.push(items[i]);
        }
    }

    if (toIndex < 0 || toIndex >= pinnedItems.length)
        return { items: items.slice(), changed: false };

    const fromPinnedIdx = pinnedItems.findIndex(item => getId(item) === fromId);
    if (fromPinnedIdx === -1 || fromPinnedIdx === toIndex)
        return { items: items.slice(), changed: false };

    const reorderedPinned = pinnedItems.slice();
    const [moved] = reorderedPinned.splice(fromPinnedIdx, 1);
    reorderedPinned.splice(toIndex, 0, moved);

    const nextItems = items.slice();
    for (let i = 0; i < pinnedSlots.length; i++)
        nextItems[pinnedSlots[i]] = reorderedPinned[i];

    return { items: nextItems, changed: true };
}
