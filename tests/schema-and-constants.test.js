import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { SchemaKey } from '../src/config/schemaKeys.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('metadata.json defines valid Clipboard Hub identity and GNOME 45-51 support', () => {
    const metadata = JSON.parse(fs.readFileSync(path.join(ROOT, 'metadata.json'), 'utf8'));

    assert.equal(metadata['uuid'], 'clipboard-hub@mahyardyn');
    assert.equal(metadata['settings-schema'], 'org.gnome.shell.extensions.clipboard-hub');
    assert.equal(metadata['gettext-domain'], 'clipboard-hub');
    assert.equal('version' in metadata, false);
    assert.equal(metadata['version-name'], '1.0.0');
    assert.deepEqual(metadata['shell-version'], ['45', '46', '47', '48', '49', '50', '51']);
    assert.equal('license' in metadata, false);
    assert.match(metadata.description, /clipboard/i);
});

test('shortcut keys define default Control+F* bindings', () => {
    const schemaXml = fs.readFileSync(
        path.join(ROOT, 'schemas/org.gnome.shell.extensions.clipboard-hub.gschema.xml'),
        'utf8'
    );
    const shortcutKeys = [
        'clear-history',
        'prev-entry',
        'next-entry',
        'toggle-menu',
        'private-mode-binding',
    ];
    for (const key of shortcutKeys) {
        const match = schemaXml.match(new RegExp(`<key\\s+name="${key}"[^>]*>[\\s\\S]*?<default>(.*?)</default>`));
        assert.ok(match, `Missing <default> for shortcut key ${key}`);
        assert.equal(match[1].includes('<Control>F'), true, `Shortcut key ${key} must have a default <Control>F* binding`);
    }
});

test('promisified load_contents_async destructures [bytes] instead of [ok, bytes]', () => {
    for (const file of ['src/storage/historyStore.js', 'src/prefs/pages.js']) {
        const src = fs.readFileSync(path.join(ROOT, file), 'utf8');
        assert.equal(
            /const\s+\[\s*(?:ok\s*,|,)\s*\w+\s*\]\s*=\s*await\b[^\n]*load_contents_async/.test(src),
            false,
            `Invalid load_contents_async destructuring in ${file}; Gio._promisify resolves to [contents, etag]`
        );
    }
});

test('SchemaKey constants match GSettings schema keys 1:1', () => {
    const schemaXml = fs.readFileSync(
        path.join(ROOT, 'schemas/org.gnome.shell.extensions.clipboard-hub.gschema.xml'),
        'utf8'
    );
    const schemaKeys = [...schemaXml.matchAll(/<key\s+[^>]*name="([^"]+)"/g)].map(m => m[1]);
    const constantKeys = Object.values(SchemaKey);

    assert.equal(constantKeys.length, 47);
    assert.deepEqual(new Set(constantKeys), new Set(schemaKeys));
    assert.equal(schemaKeys.length, constantKeys.length);
});

test('preferences and shared config modules never import Shell, St, Clutter, or Meta', () => {
    const prefFiles = ['prefs.js', 'src/prefs/pages.js', 'src/config/prefsReader.js', 'src/config/schemaKeys.js'];
    const forbidden = [
        /gi:\/\/St\b/,
        /gi:\/\/Clutter\b/,
        /gi:\/\/Meta\b/,
        /gi:\/\/Shell\b/,
        /resource:\/\/\/org\/gnome\/shell\//,
    ];

    for (const file of prefFiles) {
        const src = fs.readFileSync(path.join(ROOT, file), 'utf8');
        for (const pattern of forbidden)
            assert.equal(pattern.test(src), false, `Forbidden import ${pattern} in ${file}`);
    }
});

test('shell modules use pure ESM and avoid removed GNOME APIs', () => {
    const shellFiles = [
        'extension.js',
        'src/platform/shellCompat.js',
        'src/platform/virtualPaste.js',
        'src/storage/historyStore.js',
        'src/ui/autoClear.js',
        'src/ui/dragReorder.js',
        'src/ui/entryRow.js',
        'src/ui/icons.js',
        'src/ui/itemDialogs.js',
        'src/ui/indicator.js',
        'src/ui/menuChrome.js',
        'src/ui/tagSheet.js',
    ];

    for (const file of shellFiles) {
        const src = fs.readFileSync(path.join(ROOT, file), 'utf8');
        assert.equal(/\bimports\.(ui|gi)\b/.test(src), false, `Legacy imports.* found in ${file}`);
        assert.equal(/\bExtensionUtils\b/.test(src), false, `Legacy ExtensionUtils found in ${file}`);
        assert.equal(/\bClutter\.Color\b/.test(src), false, `Removed Clutter.Color found in ${file}`);
        assert.equal(/\bMeta\.Rectangle\b/.test(src), false, `Removed Meta.Rectangle found in ${file}`);
    }
});
