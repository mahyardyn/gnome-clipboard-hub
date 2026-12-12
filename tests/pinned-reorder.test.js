import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { reorderPinnedItems } from '../src/storage/pinnedOrder.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeItems() {
    return [
        { id: 'u1', pinned: false, text: 'unpinned-1' },
        { id: 'p1', pinned: true, text: 'pinned-1' },
        { id: 'u2', pinned: false, text: 'unpinned-2' },
        { id: 'p2', pinned: true, text: 'pinned-2' },
        { id: 'p3', pinned: true, text: 'pinned-3' },
        { id: 'u3', pinned: false, text: 'unpinned-3' },
    ];
}

test('reorderPinnedItems moves a pinned item up while preserving non-pinned positions', () => {
    const items = makeItems();
    const { items: next, changed } = reorderPinnedItems(items, 'p3', 0);

    assert.equal(changed, true);
    assert.deepEqual(next.map(i => i.id), ['u1', 'p3', 'u2', 'p1', 'p2', 'u3']);
    assert.deepEqual(items.map(i => i.id), ['u1', 'p1', 'u2', 'p2', 'p3', 'u3'], 'input array must not be mutated');
});

test('reorderPinnedItems moves a pinned item down while preserving non-pinned positions', () => {
    const items = makeItems();
    const { items: next, changed } = reorderPinnedItems(items, 'p1', 2);

    assert.equal(changed, true);
    assert.deepEqual(next.map(i => i.id), ['u1', 'p2', 'u2', 'p3', 'p1', 'u3']);
});

test('reorderPinnedItems treats same-index move as a no-op', () => {
    const items = makeItems();
    const { items: next, changed } = reorderPinnedItems(items, 'p2', 1);

    assert.equal(changed, false);
    assert.deepEqual(next.map(i => i.id), items.map(i => i.id));
});

test('reorderPinnedItems rejects invalid IDs and unpinned item IDs', () => {
    const items = makeItems();

    for (const badId of [null, undefined, '', 'missing', 'u1', 'u2']) {
        const { items: next, changed } = reorderPinnedItems(items, badId, 0);
        assert.equal(changed, false, `expected changed=false for id=${String(badId)}`);
        assert.deepEqual(next.map(i => i.id), items.map(i => i.id));
    }
});

test('reorderPinnedItems rejects out-of-bounds and non-integer target indices', () => {
    const items = makeItems();

    for (const badIndex of [-1, 3, 99, Number.NaN, 1.5, '1', null]) {
        const { items: next, changed } = reorderPinnedItems(items, 'p1', badIndex);
        assert.equal(changed, false, `expected changed=false for toIndex=${String(badIndex)}`);
        assert.deepEqual(next.map(i => i.id), items.map(i => i.id));
    }
});

test('historyStore.js delegates pinned reordering and persists updated order', () => {
    const store = fs.readFileSync(path.join(ROOT, 'src/storage/historyStore.js'), 'utf8');
    assert.ok(store.includes('reorderPinned(items, fromId, toIndex)'), 'HistoryStore must expose reorderPinned');
    assert.ok(store.includes('reorderPinnedItems('), 'HistoryStore must use reorderPinnedItems');
    assert.ok(store.includes('this.saveAll('), 'HistoryStore.reorderPinned must persist via saveAll');
    assert.ok(store.includes('get id()'), 'HistoryItem must expose id getter');
});

test('entryRow.js, dragReorder.js, and indicator.js implement E.G.O.-compliant pinned drag-and-drop', () => {
    const entryRow = fs.readFileSync(path.join(ROOT, 'src/ui/entryRow.js'), 'utf8');
    const dragReorder = fs.readFileSync(path.join(ROOT, 'src/ui/dragReorder.js'), 'utf8');
    const indicator = fs.readFileSync(path.join(ROOT, 'src/ui/indicator.js'), 'utf8');

    assert.ok(entryRow.includes('if (item.pinned)'), 'drag handle must only be added on pinned rows');
    assert.equal(entryRow.includes('makeDraggable'), false, 'must not use DND.makeDraggable');
    assert.equal(entryRow.includes('ClickAction'), false, 'must not use removed Clutter.ClickAction');

    assert.ok(indicator.includes('this._drag.destroy()'), 'indicator must destroy drag controller on destroy');
    assert.ok(indicator.includes('this._drag.clear()'), 'indicator must clean up drag state on close');
    assert.ok(indicator.includes('this._menuDragCaptureId'), 'indicator must store menu drag capture signal ID');
    assert.ok(indicator.includes('this.menu.actor.connect('), 'drag capture must attach to menu.actor (BoxPointer)');
    assert.equal(indicator.includes('this.menu.box.connect('), false, 'drag capture must not attach to menu.box');
    assert.ok(dragReorder.includes('pinnedSection.moveMenuItem('), 'dragReorder must reorder pinned rows in-place');
    assert.ok(dragReorder.includes('store.reorderPinned('), 'dragReorder must persist reordered pinned items');
    assert.ok(indicator.includes('enablePinnedDragDrop'), 'indicator must read enablePinnedDragDrop preference');
    assert.equal(indicator.includes('run_dispose'), false, 'must not call run_dispose');
});

test('enable-pinned-drag-drop schema key defaults to true and is exposed in prefs', () => {
    const schema = fs.readFileSync(
        path.join(ROOT, 'schemas/org.gnome.shell.extensions.clipboard-hub.gschema.xml'),
        'utf8'
    );
    const pages = fs.readFileSync(path.join(ROOT, 'src/prefs/pages.js'), 'utf8');
    const match = schema.match(/<key name="enable-pinned-drag-drop" type="b">\s*<default>(true|false)<\/default>/);

    assert.ok(match, 'schema must define enable-pinned-drag-drop boolean key');
    assert.equal(match[1], 'true', 'enable-pinned-drag-drop must default to true');
    assert.ok(pages.includes('SchemaKey.ENABLE_PINNED_DRAG_DROP'), 'preferences UI must expose drag-and-drop toggle');
});
