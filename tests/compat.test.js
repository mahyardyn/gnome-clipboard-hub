import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('stylesheet.css uses original ch-* classes without legacy upstream prefixes', () => {
    const css = fs.readFileSync(path.join(ROOT, 'stylesheet.css'), 'utf8');

    assert.equal(css.includes('clipboard-indicator'), false);
    assert.equal(css.includes('.ci-'), false);
    assert.equal(css.includes('.ch-panel-box'), true);
    assert.equal(css.includes('.ch-scroll-area'), true);
    assert.equal(css.includes('.ch-tag-pill'), true);
});

test('extension lifecycle and indicator clean up keybindings and actors', () => {
    const ext = fs.readFileSync(path.join(ROOT, 'extension.js'), 'utf8');
    const indicator = fs.readFileSync(path.join(ROOT, 'src/ui/indicator.js'), 'utf8');

    assert.equal(ext.includes('this._button?.destroy()'), true);
    assert.equal(ext.includes('this._button = null'), true);
    assert.equal(indicator.includes('Main.wm.addKeybinding'), true);
    assert.equal(indicator.includes('Main.wm.removeKeybinding'), true);
    assert.equal(indicator.includes('clipboard-indicator'), false);
});

test('GObject.registerClass subclasses avoid JS #private fields', () => {
    for (const file of ['src/ui/indicator.js', 'src/ui/confirmation.js']) {
        const src = fs.readFileSync(path.join(ROOT, file), 'utf8');
        const gobjPart = src.slice(src.indexOf('GObject.registerClass'));
        assert.equal(/\bthis\.#/.test(gobjPart), false, `Found #private field inside GObject subclass in ${file}`);
    }
});

test('GJS runtime modules avoid unavailable browser globals like URL', () => {
    for (const file of ['src/ui/icons.js', 'src/ui/indicator.js', 'src/ui/entryRow.js', 'src/prefs/pages.js']) {
        const src = fs.readFileSync(path.join(ROOT, file), 'utf8');
        assert.equal(/\bnew URL\s*\(/.test(src), false, `Unavailable browser global URL used in ${file}`);
    }
});

test('entry rows use Ornament.HIDDEN and clean CSS without hardcoded theme colors', () => {
    const entryRow = fs.readFileSync(path.join(ROOT, 'src/ui/entryRow.js'), 'utf8');
    const css = fs.readFileSync(path.join(ROOT, 'stylesheet.css'), 'utf8');
    const store = fs.readFileSync(path.join(ROOT, 'src/storage/historyStore.js'), 'utf8');

    assert.equal(entryRow.includes('PopupMenu.Ornament.HIDDEN'), true);
    assert.equal(entryRow.includes('PopupMenu.Ornament.DOT'), false);
    assert.equal(entryRow.includes('row.actionsOverlay.visible = revealed'), true);
    assert.equal(entryRow.includes('Clutter.BinLayout'), true);
    assert.equal(css.includes('width: 396px;'), true);
    assert.equal(/#(?:000|000000|fff|ffffff)\b/i.test(css), false);
    assert.equal(store.includes('GdkPixbuf.Pixbuf.get_file_info'), true);
});
