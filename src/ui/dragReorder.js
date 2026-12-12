import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';

import { setStageCursor } from '../platform/shellCompat.js';
import { syncRowActionsVisibility } from './entryRow.js';

export class PinnedDragController {
    #getRows;
    #setRows;
    #getPinnedSection;
    #getStore;
    #isEnabled;
    #isMenuOpen;
    #dragRow = null;
    #dragInitialUiIndex = -1;
    #dragAnchorY = 0;
    #dragStartX = 0;
    #dragStartY = 0;
    #isDragging = false;

    constructor({ getRows, setRows, getPinnedSection, getStore, isEnabled, isMenuOpen }) {
        this.#getRows = getRows;
        this.#setRows = setRows;
        this.#getPinnedSection = getPinnedSection;
        this.#getStore = getStore;
        this.#isEnabled = isEnabled;
        this.#isMenuOpen = isMenuOpen;
    }

    destroy() {
        this.clear(false);
        this.#getRows = null;
        this.#setRows = null;
        this.#getPinnedSection = null;
        this.#getStore = null;
        this.#isEnabled = null;
        this.#isMenuOpen = null;
    }

    clear(restoreOrder = false) {
        const rows = this.#getRows();
        const pinnedSection = this.#getPinnedSection();

        if (this.#dragRow && rows.includes(this.#dragRow)) {
            const row = this.#dragRow;
            row._isDragging = false;
            row.actor.remove_all_transitions();
            row.actor.translation_y = 0;
            row.actor.remove_style_class_name('ch-row-dragging');
            const clickControl = row._clickAction ?? row._clickGesture;
            if (clickControl)
                clickControl.enabled = row._activatable ?? true;
            syncRowActionsVisibility(row, row._prefs);
            if (restoreOrder && this.#isDragging && pinnedSection && this.#dragInitialUiIndex >= 0) {
                const pinnedRows = pinnedSection._getMenuItems();
                const currentIdx = pinnedRows.indexOf(row);
                if (currentIdx !== -1 && currentIdx !== this.#dragInitialUiIndex)
                    pinnedSection.moveMenuItem(row, this.#dragInitialUiIndex);
            }
        }
        if (this.#isDragging)
            setStageCursor(Meta.Cursor.DEFAULT);
        this.#dragRow = null;
        this.#dragInitialUiIndex = -1;
        this.#dragAnchorY = 0;
        this.#dragStartX = 0;
        this.#dragStartY = 0;
        this.#isDragging = false;
    }

    handleCapturedEvent(event) {
        if (this.#dragRow)
            return this.#onDragStageEvent(event);

        if (event.type() !== Clutter.EventType.BUTTON_PRESS || event.get_button() !== Clutter.BUTTON_PRIMARY)
            return Clutter.EVENT_PROPAGATE;

        const pinnedSection = this.#getPinnedSection();
        if (!this.#isEnabled() || !pinnedSection || !this.#isMenuOpen())
            return Clutter.EVENT_PROPAGATE;

        const target = global.stage.get_event_actor(event);
        const [evX, evY] = event.get_coords();

        const pinnedRows = pinnedSection._getMenuItems();
        const row = pinnedRows.find(itemRow => {
            if (!itemRow.dragHandle || !itemRow.dragHandle.visible || itemRow._isFiltered || !itemRow.item.pinned)
                return false;
            if (target && (target === itemRow.dragHandle || itemRow.dragHandle.contains(target)))
                return true;
            const [hx, hy] = itemRow.dragHandle.get_transformed_position();
            const [hw, hh] = itemRow.dragHandle.get_transformed_size();
            return evX >= hx && evX <= hx + hw && evY >= hy && evY <= hy + hh;
        });
        if (!row)
            return Clutter.EVENT_PROPAGATE;

        this.clear(false);
        this.#dragStartX = evX;
        this.#dragStartY = evY;
        this.#dragAnchorY = evY;
        this.#dragInitialUiIndex = pinnedRows.indexOf(row);
        this.#dragRow = row;
        this.#isDragging = false;
        const clickControl = row._clickAction ?? row._clickGesture;
        if (clickControl)
            clickControl.enabled = false;
        return Clutter.EVENT_STOP;
    }

    #onDragStageEvent(ev) {
        const row = this.#dragRow;
        if (!row || !this.#getRows().includes(row)) {
            this.clear(false);
            return Clutter.EVENT_PROPAGATE;
        }

        const evType = ev.type();
        if (evType === Clutter.EventType.MOTION) {
            const [x, y] = ev.get_coords();
            if (!this.#isDragging) {
                if (Math.hypot(x - this.#dragStartX, y - this.#dragStartY) < 6)
                    return Clutter.EVENT_STOP;
                this.#isDragging = true;
                row._isDragging = true;
                row.actor.add_style_class_name('ch-row-dragging');
                syncRowActionsVisibility(row, row._prefs);
                setStageCursor(Meta.Cursor.DND_IN_DRAG);
            }
            this.#onMove(row, y);
            return Clutter.EVENT_STOP;
        }

        if (evType === Clutter.EventType.BUTTON_RELEASE) {
            if (ev.get_button() !== Clutter.BUTTON_PRIMARY)
                return Clutter.EVENT_PROPAGATE;
            const wasDragging = this.#isDragging;
            const initialUiIndex = this.#dragInitialUiIndex;
            this.clear(false);
            if (wasDragging) {
                row.actor.ease({
                    translation_y: 0,
                    duration: 120,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                });
                this.#commit(row, initialUiIndex);
            }
            return Clutter.EVENT_STOP;
        }

        if (evType === Clutter.EventType.KEY_PRESS && ev.get_key_symbol() === Clutter.KEY_Escape) {
            this.clear(true);
            return Clutter.EVENT_STOP;
        }

        return Clutter.EVENT_PROPAGATE;
    }

    #onMove(row, stageY) {
        const pinnedSection = this.#getPinnedSection();
        if (this.#dragRow !== row || !pinnedSection)
            return;

        const pinnedRows = pinnedSection._getMenuItems();
        const fromUiIndex = pinnedRows.indexOf(row);
        if (fromUiIndex === -1 || pinnedRows.length <= 1)
            return;

        let targetUiIndex = fromUiIndex;
        for (let i = 0; i < fromUiIndex; i++) {
            const [, rowY] = pinnedRows[i].actor.get_transformed_position();
            const midY = rowY + pinnedRows[i].actor.get_height() / 2;
            if (stageY < midY) {
                targetUiIndex = i;
                break;
            }
        }
        if (targetUiIndex === fromUiIndex) {
            for (let i = pinnedRows.length - 1; i > fromUiIndex; i--) {
                const [, rowY] = pinnedRows[i].actor.get_transformed_position();
                const midY = rowY + pinnedRows[i].actor.get_height() / 2;
                if (stageY > midY) {
                    targetUiIndex = i;
                    break;
                }
            }
        }

        if (targetUiIndex !== fromUiIndex) {
            const rowStep = row.actor.get_height() + 2;
            pinnedSection.moveMenuItem(row, targetUiIndex);
            this.#dragAnchorY += (targetUiIndex - fromUiIndex) * rowStep;
        }

        const maxOffset = Math.max(0, row.actor.get_height() * 0.85);
        const offset = Math.max(-maxOffset, Math.min(maxOffset, stageY - this.#dragAnchorY));
        row.actor.translation_y = offset;
    }

    #commit(row, initialUiIndex) {
        const pinnedSection = this.#getPinnedSection();
        const store = this.#getStore();
        if (!pinnedSection || !store)
            return;

        const pinnedRows = pinnedSection._getMenuItems();
        const finalUiIndex = pinnedRows.indexOf(row);
        if (finalUiIndex === -1 || finalUiIndex === initialUiIndex)
            return;

        const targetStoreIndex = (pinnedRows.length - 1) - finalUiIndex;
        const rows = this.#getRows();
        const { items: nextItems, changed } = store.reorderPinned(
            rows.map(r => r.item),
            row.item.id,
            targetStoreIndex
        );
        if (changed) {
            const rowByItem = new Map(rows.map(r => [r.item, r]));
            this.#setRows(nextItems.map(item => rowByItem.get(item)));
        }
    }
}
