import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';
import { gettext as _ } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import { SchemaKey } from '../config/schemaKeys.js';

Gio._promisify(Gio.File.prototype, 'query_info_async');
Gio._promisify(Gio.File.prototype, 'enumerate_children_async');
Gio._promisify(Gio.File.prototype, 'load_contents_async');
Gio._promisify(Gio.File.prototype, 'delete_async');
Gio._promisify(Gio.FileEnumerator.prototype, 'next_files_async');

async function removeTree(file, cancellable = null) {
    const info = await file.query_info_async(
        'standard::type',
        Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
        GLib.PRIORITY_DEFAULT,
        cancellable
    );

    if (info.get_file_type() === Gio.FileType.DIRECTORY) {
        const iter = await file.enumerate_children_async(
            'standard::type',
            Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
            GLib.PRIORITY_DEFAULT,
            cancellable
        );

        while (true) {
            const batch = await iter.next_files_async(20, GLib.PRIORITY_DEFAULT, cancellable);
            if (batch.length === 0)
                break;

            await Promise.all(batch.map(childInfo => {
                const child = iter.get_child(childInfo);
                if (childInfo.get_file_type() === Gio.FileType.DIRECTORY)
                    return removeTree(child, cancellable);
                return child.delete_async(GLib.PRIORITY_DEFAULT, cancellable);
            }));
        }
    }

    return file.delete_async(GLib.PRIORITY_DEFAULT, cancellable);
}

export class PreferencesBuilder {
    #settings;
    #cacheDir;
    #window;
    #metadata;
    #stagingDir = null;
    #appRows = [];
    #exclusionGroup;
    #emptyExclusionsRow;
    #cancellable = new Gio.Cancellable();
    #signalIds = [];
    #timers = new Set();

    constructor(settings, uuid, window, metadata = {}) {
        this.#settings = settings;
        this.#cacheDir = `${GLib.get_user_cache_dir()}/${uuid}`;
        this.#window = window;
        this.#metadata = metadata;
        this.#signalIds.push(
            this.#settings.connect(`changed::${SchemaKey.PENDING_IMPORT_DIR}`, () => this.#finishImport())
        );
    }

    destroy() {
        this.#cancellable.cancel();
        for (const id of this.#timers)
            GLib.Source.remove(id);
        this.#timers.clear();
        for (const id of this.#signalIds)
            this.#settings.disconnect(id);
        this.#signalIds = [];
        this.#window = null;
        this.#settings = null;
    }

    buildPages() {
        const definitions = [
            {
                title: _('General'),
                icon: 'preferences-system-symbolic',
                groups: [this.#panelGroup(), this.#behaviorGroup(), this.#alertsGroup()],
            },
            {
                title: _('Appearance'),
                icon: 'applications-graphics-symbolic',
                groups: [this.#popupGroup(), this.#rowActionsGroup(), this.#footerControlsGroup()],
            },
            {
                title: _('Privacy'),
                icon: 'security-high-symbolic',
                groups: [this.#limitsGroup(), this.#cleanupGroup(), this.#exclusionGroupUI(), this.#archiveGroup()],
            },
            {
                title: _('Shortcuts'),
                icon: 'preferences-desktop-keyboard-shortcuts-symbolic',
                groups: [this.#shortcutsGroup(), this.#menuShortcutsGroup()],
            },
        ];

        return definitions.map(({ title, icon, groups }) => {
            const page = new Adw.PreferencesPage({ title, icon_name: icon });
            groups.forEach(group => page.add(group));
            page.add(this.#footerGroup());
            return page;
        });
    }

    #footerGroup() {
        const group = new Adw.PreferencesGroup();
        const box = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            halign: Gtk.Align.CENTER,
            valign: Gtk.Align.CENTER,
            spacing: 6,
            margin_top: 8,
            margin_bottom: 12,
        });

        const version = this.#metadata['version-name']
            ? `v${this.#metadata['version-name']}`
            : '';
        const title = this.#metadata.name || 'Clipboard Hub';
        const info = new Gtk.Label({
            label: `${title}${version ? ` ${version}` : ''}  ·  © 2026 mahyardyn  ·`,
            css_classes: ['dim-label', 'caption'],
        });
        box.append(info);

        if (this.#metadata.url) {
            const link = new Gtk.LinkButton({
                label: 'GitHub',
                uri: this.#metadata.url,
                css_classes: ['caption'],
            });
            box.append(link);
        }

        group.add(box);
        return group;
    }

    #addToggle(group, key, title, subtitle = '') {
        const row = new Adw.SwitchRow({ title, subtitle });
        this.#settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
        group.add(row);
        return row;
    }

    #addCounter(group, key, title, subtitle, lower, upper, step = 1) {
        const row = new Adw.SpinRow({
            title,
            subtitle,
            adjustment: new Gtk.Adjustment({ lower, upper, step_increment: step }),
        });
        this.#settings.bind(key, row, 'value', Gio.SettingsBindFlags.DEFAULT);
        group.add(row);
        return row;
    }

    #bindSensitivity(widget, keys, predicate) {
        const sync = () => widget.set_sensitive(predicate());
        sync();
        for (const key of keys)
            this.#signalIds.push(this.#settings.connect(`changed::${key}`, sync));
    }

    #panelGroup() {
        const group = new Adw.PreferencesGroup({ title: _('Panel Indicator') });
        const model = new Gtk.StringList();
        [_('Icon Only'), _('Active Content'), _('Icon & Content'), _('Hidden')].forEach(opt => model.append(opt));

        const combo = new Adw.ComboRow({
            title: _('Top-bar display'),
            subtitle: _('Choose how the indicator appears in the GNOME panel'),
            model,
        });
        this.#settings.bind(SchemaKey.PANEL_DISPLAY_MODE, combo, 'selected', Gio.SettingsBindFlags.DEFAULT);
        group.add(combo);

        const previewLength = this.#addCounter(
            group,
            SchemaKey.PANEL_PREVIEW_CHARS,
            _('Panel preview length'),
            _('Maximum characters shown next to the panel icon'),
            1,
            100
        );
        this.#bindSensitivity(previewLength, [SchemaKey.PANEL_DISPLAY_MODE], () => {
            const mode = this.#settings.get_int(SchemaKey.PANEL_DISPLAY_MODE);
            return mode === 1 || mode === 2;
        });

        this.#addToggle(group, SchemaKey.HIDE_PANEL_ARROW, _('Hide dropdown arrow'), _('Omit the small arrow beside the panel button'));
        this.#addToggle(group, SchemaKey.BLINK_ON_COPY, _('Flash icon on copy'), _('Briefly highlight the panel icon when new content is captured'));
        return group;
    }

    #behaviorGroup() {
        const group = new Adw.PreferencesGroup({ title: _('Behavior') });
        this.#addToggle(group, SchemaKey.PROMOTE_ON_SELECT, _('Promote selected item'), _('Move selected entries to the top of the list'));
        this.#addToggle(group, SchemaKey.PASTE_IMMEDIATELY, _('Paste on select'), _('Synthesize a paste keystroke immediately after picking an entry'));
        this.#addToggle(group, SchemaKey.TRIM_WHITESPACE, _('Trim whitespace'), _('Strip leading and trailing spaces from captured text'));
        this.#addToggle(group, SchemaKey.ALLOW_DELETE, _('Allow item deletion'), _('Permit removing individual entries from history'));
        this.#addToggle(group, SchemaKey.KEEP_ACTIVE_ON_CLEAR, _('Keep active item on clear'), _('Retain the currently selected entry when clearing history'));
        return group;
    }

    #alertsGroup() {
        const group = new Adw.PreferencesGroup({ title: _('Notifications & Confirmations') });
        this.#addToggle(group, SchemaKey.NOTIFY_COPY, _('Notify on copy'), _('Show a banner when new content is copied'));
        this.#addToggle(group, SchemaKey.NOTIFY_CYCLE, _('Notify when cycling'), _('Show a banner when stepping through entries with shortcuts'));
        this.#addToggle(group, SchemaKey.NOTIFY_CLEAR, _('Notify on clear'), _('Show a banner after history is cleared'));
        this.#addToggle(group, SchemaKey.CONFIRM_CLEAR, _('Confirm before clearing history'), _('Ask for confirmation before removing unpinned entries'));
        const confirmPinned = this.#addToggle(
            group,
            SchemaKey.CONFIRM_PINNED_DELETE,
            _('Confirm before deleting pinned items'),
            _('Ask for confirmation when deleting a pinned entry')
        );
        this.#bindSensitivity(confirmPinned, [SchemaKey.ALLOW_DELETE], () =>
            this.#settings.get_boolean(SchemaKey.ALLOW_DELETE)
        );
        return group;
    }

    #popupGroup() {
        const group = new Adw.PreferencesGroup({ title: _('Menu & Search') });
        this.#addCounter(group, SchemaKey.MENU_PREVIEW_CHARS, _('Row preview length'), _('Maximum characters displayed per entry in the menu'), 10, 100);
        this.#addToggle(group, SchemaKey.PINNED_AT_BOTTOM, _('Place pinned items at bottom'), _('Show pinned entries below regular history'));
        this.#addToggle(group, SchemaKey.ENABLE_PINNED_DRAG_DROP, _('Reorder pinned items by dragging'), _('Show a drag handle on pinned entries to reorder them'));
        this.#addToggle(group, SchemaKey.POPUP_AT_POINTER, _('Open menu at pointer'), _('Anchor the popup near the cursor when opened via shortcut'));
        this.#addToggle(group, SchemaKey.SHOW_SEARCH, _('Show search bar'), _('Include a live filter input at the top of the menu'));

        const caseRow = this.#addToggle(group, SchemaKey.SEARCH_CASE_SENSITIVE, _('Case-sensitive search'), _('Match exact letter casing when filtering'));
        const regexRow = this.#addToggle(group, SchemaKey.SEARCH_USE_REGEX, _('Regular expression search'), _('Evaluate search queries as JavaScript regular expressions'));
        const searchEnabled = () => this.#settings.get_boolean(SchemaKey.SHOW_SEARCH);
        this.#bindSensitivity(caseRow, [SchemaKey.SHOW_SEARCH], searchEnabled);
        this.#bindSensitivity(regexRow, [SchemaKey.SHOW_SEARCH], searchEnabled);
        return group;
    }

    #rowActionsGroup() {
        const group = new Adw.PreferencesGroup({ title: _('Row Action Buttons') });

        const modes = ['hover', 'always', 'hidden'];
        const modeModel = new Gtk.StringList();
        [_('On hover & focus'), _('Always visible'), _('Hidden')].forEach(opt => modeModel.append(opt));
        const actionsCombo = new Adw.ComboRow({
            title: _('Row action buttons'),
            subtitle: _('Choose when per-entry action buttons are displayed'),
            model: modeModel,
        });
        const syncCombo = () => {
            const idx = modes.indexOf(this.#settings.get_string(SchemaKey.ROW_ACTIONS_VISIBILITY));
            actionsCombo.selected = idx >= 0 ? idx : 0;
        };
        syncCombo();
        actionsCombo.connect('notify::selected', () => {
            const value = modes[actionsCombo.selected] ?? 'hover';
            if (this.#settings.get_string(SchemaKey.ROW_ACTIONS_VISIBILITY) !== value)
                this.#settings.set_string(SchemaKey.ROW_ACTIONS_VISIBILITY, value);
        });
        this.#signalIds.push(
            this.#settings.connect(`changed::${SchemaKey.ROW_ACTIONS_VISIBILITY}`, syncCombo)
        );
        group.add(actionsCombo);

        const rowActionToggles = [
            this.#addToggle(group, SchemaKey.SHOW_PASTE_ACTION, _('Row paste button'), _('Show a quick-paste button on each entry')),
            this.#addToggle(group, SchemaKey.SHOW_PIN_ACTION, _('Row pin button'), _('Show a pin button on each entry')),
            this.#addToggle(group, SchemaKey.SHOW_TAG_ACTION, _('Row tag button'), _('Show a tag button on each entry')),
            this.#addToggle(group, SchemaKey.SHOW_EDIT_ACTION, _('Row edit button'), _('Show an inline edit button on text entries')),
            this.#addToggle(group, SchemaKey.SHOW_PREVIEW_ACTION, _('Row preview button'), _('Show a lightbox preview button on image entries')),
        ];
        const actionsVisible = () => this.#settings.get_string(SchemaKey.ROW_ACTIONS_VISIBILITY) !== 'hidden';
        for (const row of rowActionToggles)
            this.#bindSensitivity(row, [SchemaKey.ROW_ACTIONS_VISIBILITY], actionsVisible);

        const deleteRow = this.#addToggle(group, SchemaKey.SHOW_DELETE_ACTION, _('Row delete button'), _('Show a delete button on each entry'));
        this.#bindSensitivity(
            deleteRow,
            [SchemaKey.ROW_ACTIONS_VISIBILITY, SchemaKey.ALLOW_DELETE],
            () => actionsVisible() && this.#settings.get_boolean(SchemaKey.ALLOW_DELETE)
        );
        return group;
    }

    #footerControlsGroup() {
        const group = new Adw.PreferencesGroup({ title: _('Footer Controls') });
        this.#addToggle(group, SchemaKey.SHOW_PRIVATE_TOGGLE, _('Private Mode switch'), _('Show the Private Mode toggle in the menu footer'));
        this.#addToggle(group, SchemaKey.SHOW_CLEAR_ACTION, _('Clear History action'), _('Show the Clear History button in the menu footer'));
        this.#addToggle(group, SchemaKey.SHOW_PREFS_ACTION, _('Settings action'), _('Show the Settings button in the menu footer'));
        return group;
    }

    #limitsGroup() {
        const group = new Adw.PreferencesGroup({ title: _('Storage & Caching') });
        this.#addCounter(group, SchemaKey.HISTORY_LIMIT, _('History capacity'), _('Maximum number of unpinned entries retained'), 1, 10000);
        this.#addCounter(group, SchemaKey.CACHE_MAX_MB, _('Max cache size (MB)'), _('Maximum size of history.json before pruning unpinned items'), 1, 1024);
        this.#addToggle(group, SchemaKey.PERSIST_PINNED_ONLY, _('Persist pinned items only'), _('Keep unpinned entries in memory only without writing to disk'));
        this.#addToggle(group, SchemaKey.STORE_IMAGES, _('Cache copied images'), _('Save copied image blobs in the local cache directory'));
        return group;
    }

    #cleanupGroup() {
        const group = new Adw.PreferencesGroup({ title: _('Automatic Cleanup') });
        this.#addToggle(group, SchemaKey.CLEAR_ON_STARTUP, _('Clear on session start'), _('Purge cached history when the GNOME session starts'));

        this.#addToggle(
            group,
            SchemaKey.AUTO_CLEAR_ENABLED,
            _('Scheduled cleanup'),
            _('Automatically clear unpinned history at fixed intervals')
        );
        const interval = this.#addCounter(
            group,
            SchemaKey.AUTO_CLEAR_MINUTES,
            _('Cleanup interval (minutes)'),
            _('Minutes between automatic cleanups'),
            1,
            10080
        );

        this.#bindSensitivity(interval, [SchemaKey.AUTO_CLEAR_ENABLED], () =>
            this.#settings.get_boolean(SchemaKey.AUTO_CLEAR_ENABLED)
        );
        return group;
    }

    #shortcutsGroup() {
        const group = new Adw.PreferencesGroup({ title: _('Global Keybindings') });
        this.#addToggle(group, SchemaKey.SHORTCUTS_ENABLED, _('Enable global shortcuts'), _('Activate keyboard shortcuts for menu, cycling, and private mode'));

        const bindings = [
            [SchemaKey.SHORTCUT_TOGGLE_MENU, _('Open or close menu')],
            [SchemaKey.SHORTCUT_PRIVATE_MODE, _('Toggle Private Mode')],
            [SchemaKey.SHORTCUT_CLEAR_HISTORY, _('Clear history')],
            [SchemaKey.SHORTCUT_PREV_ITEM, _('Previous entry')],
            [SchemaKey.SHORTCUT_NEXT_ITEM, _('Next entry')],
        ];

        for (const [key, title] of bindings) {
            const button = this.#shortcutButton(key);
            const row = new Adw.ActionRow({ title, activatable_widget: button });
            row.add_suffix(button);
            this.#bindSensitivity(row, [SchemaKey.SHORTCUTS_ENABLED], () =>
                this.#settings.get_boolean(SchemaKey.SHORTCUTS_ENABLED)
            );
            group.add(row);
        }
        return group;
    }

    #menuShortcutsGroup() {
        const group = new Adw.PreferencesGroup({
            title: _('Menu Shortcuts'),
            description: _('Keyboard controls available while the clipboard popup menu is open.'),
        });

        const items = [
            ['Return', _('Select item')],
            ['v', _('Quick paste')],
            ['p', _('Pin / unpin')],
            ['t', _('Edit tags')],
            ['e', _('Edit text inline')],
            ['h', _('Preview image')],
            ['Delete', _('Remove entry')],
        ];

        for (const [accelerator, title] of items) {
            const row = new Adw.ActionRow({ title, activatable: false });
            row.add_suffix(new Gtk.ShortcutLabel({
                accelerator,
                valign: Gtk.Align.CENTER,
            }));
            group.add(row);
        }

        return group;
    }

    #shortcutButton(key) {
        const shortcutLabel = new Gtk.ShortcutLabel({
            disabled_text: _('Disabled'),
            valign: Gtk.Align.CENTER,
        });
        const promptLabel = new Gtk.Label({
            label: _('Press shortcut...'),
            css_classes: ['dim-label'],
        });
        const button = new Gtk.Button({
            has_frame: false,
            valign: Gtk.Align.CENTER,
            child: shortcutLabel,
        });

        let listening = false;
        let controller = null;
        let debounceId = 0;

        const syncLabel = () => {
            shortcutLabel.set_accelerator(this.#settings.get_strv(key)[0] || '');
            button.set_child(shortcutLabel);
        };
        syncLabel();
        this.#signalIds.push(
            this.#settings.connect(`changed::${key}`, () => {
                if (!listening)
                    syncLabel();
            })
        );

        const stopListening = () => {
            if (debounceId) {
                this.#timers.delete(debounceId);
                GLib.Source.remove(debounceId);
                debounceId = 0;
            }
            if (controller) {
                button.remove_controller(controller);
                controller = null;
            }
            listening = false;
            syncLabel();
        };

        button.connect('clicked', () => {
            if (listening) {
                stopListening();
                return;
            }

            listening = true;
            button.set_child(promptLabel);

            controller = new Gtk.EventControllerKey();
            button.add_controller(controller);

            controller.connect('key-pressed', (_ec, keyval, keycode, state) => {
                if (debounceId) {
                    this.#timers.delete(debounceId);
                    GLib.Source.remove(debounceId);
                    debounceId = 0;
                }

                const mask = state & Gtk.accelerator_get_default_mod_mask();
                if (mask === 0 && keyval === Gdk.KEY_Escape) {
                    stopListening();
                    return Gdk.EVENT_STOP;
                }
                if (mask === 0 && keyval === Gdk.KEY_BackSpace) {
                    this.#settings.set_strv(key, []);
                    stopListening();
                    return Gdk.EVENT_STOP;
                }

                const accel = Gtk.accelerator_name_with_keycode(null, keyval, keycode, mask);
                debounceId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 350, () => {
                    this.#timers.delete(debounceId);
                    debounceId = 0;
                    this.#settings.set_strv(key, accel ? [accel] : []);
                    stopListening();
                    return GLib.SOURCE_REMOVE;
                });
                this.#timers.add(debounceId);

                return Gdk.EVENT_STOP;
            });
        });

        return button;
    }

    #exclusionGroupUI() {
        this.#exclusionGroup = new Adw.PreferencesGroup({
            title: _('Excluded Applications'),
            description: _('Ignore clipboard updates while any listed WM_CLASS window is focused.'),
        });

        const entryRow = new Adw.EntryRow({
            title: _('Add application WM_CLASS'),
            tooltip_text: _('WM_CLASS name, e.g. KeePassXC'),
            show_apply_button: true,
        });

        const appendApp = raw => {
            const name = raw.trim();
            if (!name)
                return;
            const list = this.#settings.get_strv(SchemaKey.IGNORED_APPS);
            if (!list.includes(name)) {
                list.push(name);
                this.#settings.set_strv(SchemaKey.IGNORED_APPS, list);
                this.#appendExcludedRow(name);
            }
            entryRow.set_text('');
        };

        entryRow.connect('apply', () => appendApp(entryRow.get_text()));

        const pickerBtn = new Gtk.MenuButton({
            icon_name: 'view-list-symbolic',
            css_classes: ['flat'],
            valign: Gtk.Align.CENTER,
            tooltip_text: _('Pick from installed apps'),
            popover: this.#installedAppsPopover(appId => appendApp(appId)),
        });

        entryRow.add_suffix(pickerBtn);
        this.#exclusionGroup.add(entryRow);

        this.#emptyExclusionsRow = new Adw.ActionRow({
            title: _('No excluded applications'),
            activatable: false,
            css_classes: ['dim-label'],
        });
        this.#exclusionGroup.add(this.#emptyExclusionsRow);

        for (const app of this.#settings.get_strv(SchemaKey.IGNORED_APPS))
            this.#appendExcludedRow(app);

        this.#syncExclusionsEmpty();
        return this.#exclusionGroup;
    }

    #installedAppsPopover(onSelect) {
        const popover = new Gtk.Popover();
        const listBox = new Gtk.ListBox({ selection_mode: Gtk.SelectionMode.NONE });
        const scroller = new Gtk.ScrolledWindow({
            hscrollbar_policy: Gtk.PolicyType.NEVER,
            min_content_width: 260,
            max_content_height: 280,
            child: listBox,
        });

        const apps = Gio.AppInfo.get_all()
            .filter(app => app.should_show())
            .sort((a, b) => a.get_name().localeCompare(b.get_name()));

        for (const app of apps) {
            const id = (app.get_id() || '').replace(/\.desktop$/, '');
            if (!id)
                continue;
            const row = new Adw.ActionRow({
                title: app.get_name(),
                subtitle: id,
                activatable: true,
            });
            row.connect('activated', () => {
                popover.popdown();
                onSelect(id);
            });
            listBox.append(row);
        }

        popover.set_child(scroller);
        return popover;
    }

    #appendExcludedRow(name) {
        const row = new Adw.ActionRow({ title: name });
        const removeBtn = new Gtk.Button({
            icon_name: 'edit-delete-symbolic',
            css_classes: ['flat'],
            valign: Gtk.Align.CENTER,
            tooltip_text: _('Remove'),
        });
        removeBtn.connect('clicked', () => {
            const updated = this.#settings.get_strv(SchemaKey.IGNORED_APPS).filter(item => item !== name);
            this.#settings.set_strv(SchemaKey.IGNORED_APPS, updated);
            this.#exclusionGroup.remove(row);
            this.#appRows = this.#appRows.filter(item => item !== row);
            this.#syncExclusionsEmpty();
        });
        row.add_suffix(removeBtn);
        this.#appRows.push(row);
        this.#exclusionGroup.add(row);
        this.#syncExclusionsEmpty();
    }

    #syncExclusionsEmpty() {
        this.#emptyExclusionsRow.visible = this.#appRows.length === 0;
    }

    #archiveGroup() {
        const group = new Adw.PreferencesGroup({
            title: _('Backup & Restore'),
            description: _('Export or import clipboard history and cached images as a .tar.gz archive.'),
        });

        const exportRow = new Adw.ActionRow({
            title: _('Export archive'),
            subtitle: _('Save history index and cached images to disk'),
            activatable: true,
        });
        exportRow.add_suffix(new Gtk.Image({ icon_name: 'document-save-symbolic' }));
        exportRow.connect('activated', () => this.#exportArchive());
        group.add(exportRow);

        const importRow = new Adw.ActionRow({
            title: _('Import archive'),
            subtitle: _('Merge entries from a previously exported archive'),
            activatable: true,
        });
        importRow.add_suffix(new Gtk.Image({ icon_name: 'document-open-symbolic' }));
        importRow.connect('activated', () => this.#importArchive());
        group.add(importRow);

        return group;
    }

    #showAlert(detail) {
        const dialog = new Gtk.AlertDialog({
            message: _('Clipboard history import/export failed'),
            detail,
            buttons: [_('OK')],
        });
        dialog.choose(this.#window, null, () => {});
    }

    #pickArchive(save) {
        const filter = new Gtk.FileFilter({ name: _('Clipboard history archives') });
        filter.add_pattern('*.tar.gz');
        const dialog = new Gtk.FileDialog({
            title: save ? _('Export clipboard history') : _('Import clipboard history'),
            accept_label: save ? _('Export') : _('Import'),
            default_filter: filter,
        });
        if (save)
            dialog.initial_name = 'clipboard-history.tar.gz';

        return new Promise((resolve, reject) => {
            const finish = (source, result) => {
                try {
                    const file = save ? source.save_finish(result) : source.open_finish(result);
                    resolve(file.get_path());
                } catch (err) {
                    if (err.matches(Gtk.DialogError, Gtk.DialogError.DISMISSED))
                        resolve(null);
                    else
                        reject(err);
                }
            };
            if (save)
                dialog.save(this.#window, null, finish);
            else
                dialog.open(this.#window, null, finish);
        });
    }

    #exec(argv) {
        const proc = Gio.Subprocess.new(argv, Gio.SubprocessFlags.STDERR_PIPE);
        return new Promise((resolve, reject) => {
            proc.communicate_utf8_async(null, null, (source, result) => {
                try {
                    const [, , stderr] = source.communicate_utf8_finish(result);
                    if (source.get_successful())
                        resolve();
                    else
                        reject(new Error(stderr || argv[0]));
                } catch (err) {
                    reject(err);
                }
            });
        });
    }

    async #exportArchive() {
        try {
            const archivePath = await this.#pickArchive(true);
            if (!archivePath)
                return;

            const indexName = GLib.file_test(`${this.#cacheDir}/history.json`, GLib.FileTest.EXISTS)
                ? 'history.json'
                : 'registry.txt';
            const indexPath = `${this.#cacheDir}/${indexName}`;
            if (!GLib.file_test(indexPath, GLib.FileTest.EXISTS))
                throw new Error(_('Clipboard history is empty'));

            const [contents] = await Gio.File.new_for_path(indexPath).load_contents_async(this.#cancellable);
            const images = JSON.parse(new TextDecoder().decode(contents))
                .filter(entry => entry.mimetype && entry.mimetype.startsWith('image/'))
                .map(entry => GLib.path_get_basename(entry.contents))
                .filter(name => GLib.file_test(`${this.#cacheDir}/${name}`, GLib.FileTest.EXISTS));

            await this.#exec([
                'tar', '-czf', archivePath, '-C', this.#cacheDir, indexName, ...new Set(images),
            ]);
            this.#window.add_toast(new Adw.Toast({ title: _('Clipboard history exported') }));
        } catch (err) {
            this.#showAlert(err.message);
        }
    }

    async #importArchive() {
        let dir = null;
        try {
            const archivePath = await this.#pickArchive(false);
            if (!archivePath)
                return;

            dir = GLib.dir_make_tmp('clipboard-hub-import-XXXXXX');
            await this.#exec(['tar', '-xzf', archivePath, '-C', dir]);

            const indexName = GLib.file_test(`${dir}/history.json`, GLib.FileTest.EXISTS)
                ? 'history.json'
                : 'registry.txt';
            const indexFile = Gio.File.new_for_path(`${dir}/${indexName}`);
            const info = await indexFile.query_info_async(
                'standard::type',
                Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
                GLib.PRIORITY_DEFAULT,
                this.#cancellable
            );
            const type = info.get_file_type();
            if (type !== Gio.FileType.REGULAR)
                throw new Error(_('The selected file is not a clipboard history archive'));

            const [contents] = await indexFile.load_contents_async(this.#cancellable);
            if (!Array.isArray(JSON.parse(new TextDecoder().decode(contents))))
                throw new Error(_('The selected file is not a clipboard history archive'));

            this.#stagingDir = dir;
            this.#settings.set_string(SchemaKey.PENDING_IMPORT_DIR, dir);
        } catch (err) {
            if (dir) {
                removeTree(Gio.File.new_for_path(dir))
                    .catch(cleanErr => console.warn(`Clipboard Hub: cleanup failed: ${cleanErr.message}`));
            }
            this.#showAlert(err.message);
        }
    }

    #finishImport() {
        if (this.#settings.get_string(SchemaKey.PENDING_IMPORT_DIR) || !this.#stagingDir)
            return;
        removeTree(Gio.File.new_for_path(this.#stagingDir))
            .catch(cleanErr => console.warn(`Clipboard Hub: cleanup failed: ${cleanErr.message}`));
        this.#stagingDir = null;
        this.#window.add_toast(new Adw.Toast({ title: _('Clipboard history imported') }));
    }
}
