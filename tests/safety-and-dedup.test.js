import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('indicator.js uses safe deferred deletion without ModalDialog', () => {
    const indicator = fs.readFileSync(path.join(ROOT, 'src/ui/indicator.js'), 'utf8');
    assert.equal(indicator.includes('ConfirmationController'), false, 'ModalDialog ConfirmationController must not be used');
    assert.ok(indicator.includes('_idle('), 'indicator.js must use _idle() for deferred deletion');
    assert.ok(indicator.includes('row._deleting'), 'indicator.js must guard against re-entrant deletion');
    assert.ok(indicator.includes('remove_all_transitions'), 'indicator.js must stop transitions before destruction');
    assert.ok(indicator.includes('_moveFocusAwayFromRow'), 'indicator.js must move focus away before destruction');
});

test('indicator.js deduplicates clipboard images using SHA-256 hash', () => {
    const indicator = fs.readFileSync(path.join(ROOT, 'src/ui/indicator.js'), 'utf8');
    assert.ok(indicator.includes('GLib.ChecksumType.SHA256'), 'indicator.js must compute SHA-256 hash for images');
    assert.ok(indicator.includes('r.item.hash === item.hash'), 'indicator.js must check existing image hashes before persistBlob');
});

test('historyStore.js renders 60x40 top-biased cover thumbnails', () => {
    const store = fs.readFileSync(path.join(ROOT, 'src/storage/historyStore.js'), 'utf8');
    assert.ok(store.includes('width: 60'), 'thumbnail width must be 60');
    assert.ok(store.includes('height: 40'), 'thumbnail height must be 40');
    assert.ok(store.includes('background-size: cover'), 'thumbnail must use cover crop');
    assert.ok(store.includes('background-position: center top'), 'thumbnail must use top-biased crop');
});

test('stylesheet.css has no hardcoded #fff or #000 colors', () => {
    const css = fs.readFileSync(path.join(ROOT, 'stylesheet.css'), 'utf8');
    assert.equal(/#(fff|000)\b/i.test(css), false, 'stylesheet.css must not hardcode #fff or #000');
});

test('indicator.js supports debounced live settings, in-popup tag sheet, and live tooltips', () => {
    const indicator = fs.readFileSync(path.join(ROOT, 'src/ui/indicator.js'), 'utf8');
    assert.ok(indicator.includes('_prefsDebounceId'), 'indicator.js must debounce numeric settings changes');
    assert.ok(indicator.includes('_openTagSheet'), 'indicator.js must provide in-popup tag sheet');
    assert.ok(indicator.includes('_syncFooterTooltips'), 'indicator.js must sync live shortcut tooltips');
});
