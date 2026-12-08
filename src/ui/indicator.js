import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as BoxPointer from 'resource:///org/gnome/shell/ui/boxpointer.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import { gettext as _ } from 'resource:///org/gnome/shell/extensions/extension.js';

import { SchemaKey } from '../config/schemaKeys.js';
import {
    boxLayoutProps,
    createNotification,
    createNotificationSource,
    menuContainer,
    pushNotification,
    updateNotificationBody,
} from '../platform/shellCompat.js';
import { PasteSynthesizer } from '../platform/virtualPaste.js';
import { HistoryItem, HistoryStore } from '../storage/historyStore.js';
import {
    applyBidiAndEllipsize,
    createEntryRow,
    formatByteSize,
    formatImageMime,
    formatRelativeTime,
    syncRowActionsVisibility,
    syncRowColorSwatch,
    syncRowTagPill,
} from './entryRow.js';
import { clearIconCache, createSymbolicIcon, getSymbolicGicon } from './icons.js';
import { ImageLightbox, openEditPrompt, openQuickLook, openTagPrompt } from './itemDialogs.js';

const CLIPBOARD = St.ClipboardType.CLIPBOARD;
const PANEL_ICON = 'edit-paste-symbolic';
const CYCLE_COMMIT_DELAY_MS = 750;

const SUPPORTED_MIMES = [
    'text/plain;charset=utf-8',
    'UTF8_STRING',
    'text/plain',
    'STRING',
    'image/gif',
    'image/png',
    'image/jpg',
    'image/jpeg',
    'image/webp',
    'image/svg+xml',
    'text/html',
];

function formatPreviewText(text, maxChars) {
    const collapsed = text.replace(/\s+/g, ' ').trim();
    const chars = [...collapsed];
    if (chars.length <= maxChars)
        return collapsed;
    return `${chars.slice(0, Math.max(0, maxChars - 1)).join('').trimEnd()}...`;
}

export const HubPanelButton = GObject.registerClass({
    GTypeName: 'ClipboardHubPanelButton',
}, class HubPanelButton extends PanelMenu.Button {
    _init(ctx) {
        super._init(0.0, 'ClipboardHub');

        this._ctx = ctx;
        this._idleFooterText = ctx.versionLabel ?? '';
        this._store = new HistoryStore(ctx);
        this._paste = new PasteSynthesizer();
        this._confirm = null;
        this._lightbox = new ImageLightbox();
        this._prefs = {};
        this._rows = [];
        this._privateMode = false;
        this._cancellable = new Gio.Cancellable();
        this._historyReady = false;
        this._syncing = false;
        this._suppressPanelUpdate = false;
        this._pendingFocusRow = null;
        this._pendingPromote = [];
        this._promoteOnCloseId = 0;
        this._timers = new Set();
        this._cycleTimerId = 0;
        this._cleanupTimerId = 0;
        this._countdownTimerId = 0;
        this._confirmTimerId = 0;
        this._shortcutKeys = [];
        this._settingsId = 0;
        this._intervalMinutesId = 0;
        this._intervalEnabledId = 0;
        this._selectionId = 0;
        this._selectionObj = null;
        this._menuOpenId = 0;
        this._menuFocusId = 0;
        this._notifSource = null;

        this._pointerAnchor = new Clutter.Actor({ opacity: 0, width: 1, height: 1 });
        Main.uiGroup.add_child(this._pointerAnchor);

        this._menuOpenId = this.menu.connect('open-state-changed', (_menu, isOpen) => {
            if (!isOpen)
                this.menu.sourceActor = this;
        });

        this._buildPanelWidget();
        this._readPrefs();
        this._settingsId = this._ctx.settings.connect('changed', (_s, key) => this._onPrefsChanged(key));
        if (this._prefs.shortcutsEnabled)
            this._registerShortcuts();

        this._applyPanelLayout();

        this._populateMenu().then(() => {
            if (this._cancellable.is_cancelled())
                return;

            this._applyPanelLayout();
            this._attachSelectionWatcher();
            this._initAutoClear();
            this._historyReady = true;
            this._processPendingImport();
        }).catch(err => this._logError('menu setup failed', err));
    }

    _logError(context, err) {
        if (!err?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
            console.error(`Clipboard Hub: ${context}`, err);
    }

    destroy() {
        this._cancellable.cancel();
        this._detachPrefs();
        this._unregisterShortcuts();
        this._detachSelectionWatcher();
        this._clearAllTimers();
        this._lightbox.close();
        this._paste.destroy();
        this._store.destroy();
        this._destroyNotifSource();
        clearIconCache();

        if (this._menuOpenId) {
            this.menu.disconnect(this._menuOpenId);
            this._menuOpenId = 0;
        }
        if (this._menuFocusId) {
            this.menu.disconnect(this._menuFocusId);
            this._menuFocusId = 0;
        }
        if (this._promoteOnCloseId) {
            this.menu.disconnect(this._promoteOnCloseId);
            this._promoteOnCloseId = 0;
        }

        this._pointerAnchor?.destroy();
        this._pointerAnchor = null;
        this._lightbox = null;
        this._confirm = null;
        this._paste = null;
        this._store = null;
        this._ctx = null;
        this._rows = [];
        this._pendingFocusRow = null;
        this._pendingPromote = [];
        this._filterChips?.clear();
        this._filterChips = null;

        for (const actor of [
            this._emptyBox,
            this._privateBanner,
            this._searchRow,
            this._filterRow,
            this._tagSubRow,
            this._headerDivider,
            this._historyDivider,
            this._filterEmptyRow,
            this._footerRow,
        ]) {
            if (actor && !actor.get_parent())
                actor.destroy();
        }

        super.destroy();
    }

    _after(ms, fn) {
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            this._timers.delete(id);
            if (!this._cancellable.is_cancelled())
                fn();
            return GLib.SOURCE_REMOVE;
        });
        this._timers.add(id);
        return id;
    }

    _idle(fn) {
        const id = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._timers.delete(id);
            if (!this._cancellable.is_cancelled())
                fn();
            return GLib.SOURCE_REMOVE;
        });
        this._timers.add(id);
        return id;
    }

    _every(ms, fn) {
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            if (this._cancellable.is_cancelled()) {
                this._timers.delete(id);
                return GLib.SOURCE_REMOVE;
            }
            return fn() ? GLib.SOURCE_CONTINUE : GLib.SOURCE_REMOVE;
        });
        this._timers.add(id);
        return id;
    }

    _cancelTimer(id) {
        if (!id)
            return 0;
        this._timers.delete(id);
        GLib.Source.remove(id);
        return 0;
    }

    _clearAllTimers() {
        this._cycleTimerId = 0;
        this._cleanupTimerId = 0;
        this._countdownTimerId = 0;
        this._confirmTimerId = 0;
        for (const id of this._timers)
            GLib.Source.remove(id);
        this._timers.clear();
    }

    _buildPanelWidget() {
        this._panelBox = new St.BoxLayout({
            style_class: 'panel-status-menu-box ch-panel-box',
        });

        this._panelIcon = createSymbolicIcon('ch-clipboard-symbolic', 'system-status-icon ch-panel-icon', 16);

        this._panelText = new St.Label({
            text: _('...'),
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._panelImage = new St.Bin({
            style_class: 'ch-panel-thumb-wrap',
        });

        this._panelArrow = PopupMenu.arrowIcon(St.Side.BOTTOM);

        this._panelBox.add_child(this._panelIcon);
        this._panelBox.add_child(this._panelText);
        this._panelBox.add_child(this._panelImage);
        this._panelBox.add_child(this._panelArrow);
        this.add_child(this._panelBox);
    }

    _renderPanelPreview(item) {
        const mode = this._prefs.displayMode;
        if (this._suppressPanelUpdate || (mode !== 1 && mode !== 2))
            return;

        if (!item || this._privateMode) {
            this._panelImage.destroy_all_children();
            this._panelText.set_text('...');
            return;
        }

        if (item.isText) {
            this._panelText.set_text(formatPreviewText(item.text(), this._prefs.panelPreviewChars));
            this._panelImage.destroy_all_children();
        } else if (item.isImage) {
            this._panelText.set_text('');
            this._panelImage.destroy_all_children();
            this._store.createPreviewIcon(item).then(icon => {
                if (this._cancellable.is_cancelled() || !icon)
                    return;
                icon.add_style_class_name('ch-panel-thumb');
                icon.y_align = Clutter.ActorAlign.CENTER;
                this._after(0, () => this._panelImage?.set_child(icon));
            }).catch(err => this._logError('failed to render panel preview', err));
        }
    }

    _flashPanelIcon() {
        if (!this._prefs.blinkOnCopy || !this._panelIcon)
            return;

        this.set_style('background-color: rgba(255, 255, 255, 0.9);');
        this._panelIcon.set_style('color: rgba(0, 0, 0, 0.9);');
        this._after(200, () => {
            this.set_style(null);
            this._panelIcon?.set_style(null);
        });
    }

    async _populateMenu() {
        if (this._prefs.clearOnStartup)
            await this._store.purgeAll();
        const items = await this._store.loadAll();
        if (this._cancellable.is_cancelled())
            return;

        menuContainer(this.menu).add_style_class_name('ch-popup-menu');
        this._activeFilter = 'all';
        this._activeTagFilter = null;
        this._defaultHint = '';

        this._privateBanner = new St.BoxLayout({
            style_class: 'ch-private-banner',
            x_expand: true,
        });
        const bannerBox = new St.BoxLayout({
            style_class: 'ch-private-banner-box',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        bannerBox.add_child(new St.Label({
            text: _('Private mode — clipboard tracking paused'),
            style_class: 'ch-private-banner-text',
            x_expand: true,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        }));
        this._privateBanner.add_child(bannerBox);

        this._searchRow = new St.BoxLayout({
            style_class: 'ch-search-row',
            x_expand: true,
        });

        this._searchShell = new St.BoxLayout({
            style_class: 'ch-search-shell',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._searchShell.add_child(createSymbolicIcon('ch-search-symbolic', 'system-status-icon ch-search-icon', 14));

        this._searchInput = new St.Entry({
            name: 'clipboardHubSearch',
            style_class: 'ch-search-entry',
            can_focus: true,
            hint_text: _('Search clipboard history...'),
            track_hover: true,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        const searchText = this._searchInput.get_clutter_text();
        searchText.connect('text-changed', () => this._filterRows());
        searchText.connect('key-focus-in', () => this._searchShell.add_style_class_name('ch-search-focused'));
        searchText.connect('key-focus-out', () => this._searchShell.remove_style_class_name('ch-search-focused'));
        searchText.connect('key-press-event', (_actor, event) => {
            if (event.get_key_symbol() === Clutter.KEY_Escape && this._searchInput.get_text().length > 0) {
                this._searchInput.set_text('');
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });
        this._searchShell.add_child(this._searchInput);

        this._searchClearBtn = new St.Button({
            style_class: 'ch-search-inline-btn',
            can_focus: true,
            accessible_name: _('Clear search'),
            child: createSymbolicIcon('ch-close-symbolic', 'system-status-icon', 13),
            visible: false,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._searchClearBtn.connect('clicked', () => {
            this._searchInput.set_text('');
            global.stage.set_key_focus(this._searchInput);
        });
        this._searchShell.add_child(this._searchClearBtn);

        this._caseToggleBtn = new St.Button({
            style_class: 'ch-search-toggle-btn',
            can_focus: true,
            toggle_mode: true,
            accessible_name: _('Case-sensitive search'),
            child: new St.Label({ text: 'Aa', y_align: Clutter.ActorAlign.CENTER }),
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._caseToggleBtn.connect('clicked', () => {
            this._ctx.settings.set_boolean(SchemaKey.SEARCH_CASE_SENSITIVE, !this._prefs.caseSensitive);
        });
        this._searchShell.add_child(this._caseToggleBtn);

        this._regexToggleBtn = new St.Button({
            style_class: 'ch-search-toggle-btn ch-search-regex-btn',
            can_focus: true,
            toggle_mode: true,
            accessible_name: _('Regular expression search'),
            child: new St.Label({ text: '.*', y_align: Clutter.ActorAlign.CENTER }),
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._regexToggleBtn.connect('clicked', () => {
            this._ctx.settings.set_boolean(SchemaKey.SEARCH_USE_REGEX, !this._prefs.useRegex);
        });
        this._searchShell.add_child(this._regexToggleBtn);
        this._syncSearchToggles();

        this._searchRow.add_child(this._searchShell);

        this._filterRow = new St.BoxLayout({
            style_class: 'ch-filter-row',
            x_expand: true,
        });
        const filterBox = new St.BoxLayout({
            style_class: 'ch-filter-bar',
            x_expand: true,
        });
        this._filterChips = new Map();
        const chips = [
            ['all', _('All')],
            ['pinned', _('Pinned')],
            ['images', _('Images')],
            ['tags', _('Tags')],
        ];
        for (const [id, label] of chips) {
            const chip = new St.Button({
                label,
                style_class: id === 'all' ? 'ch-filter-chip ch-filter-chip-active' : 'ch-filter-chip',
                can_focus: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            chip.connect('clicked', () => this._setActiveFilter(id));
            this._filterChips.set(id, chip);
            filterBox.add_child(chip);
        }
        this._filterRow.add_child(filterBox);

        this._tagSubRow = new St.BoxLayout({
            style_class: 'ch-tag-sub-row',
            x_expand: true,
            visible: false,
        });

        this._headerDivider = new St.Widget({
            style_class: 'ch-divider',
            x_expand: true,
        });

        this._menuFocusId = this.menu.connect('open-state-changed', (_self, open) => {
            if (open) {
                if (!this._pendingFocusRow && this._activeFilter !== 'all')
                    this._setActiveFilter('all');
                this._cancelInlineClear();
                this._setHoverHint('');
                this._resetScroll();
            } else {
                this._cancelInlineClear();
                this._setHoverHint('');
            }

            this._after(50, () => {
                if (!open || !this.menu.isOpen)
                    return;

                if (this._pendingFocusRow) {
                    const row = this._pendingFocusRow;
                    this._pendingFocusRow = null;
                    global.stage.set_key_focus(row.actor);
                } else if (this._prefs.showSearch && this._rows.length > 0) {
                    this._searchInput.set_text('');
                    global.stage.set_key_focus(this._searchInput);
                } else if (this._rows.length > 0) {
                    const active = this._activeRow();
                    if (active)
                        global.stage.set_key_focus(active.actor);
                } else if (this._prefs.showPrivateToggle && this._privateBtn) {
                    global.stage.set_key_focus(this._privateBtn);
                }
            });
        });

        this._pinnedHeader = new St.BoxLayout({
            style_class: 'ch-section-header',
            x_expand: true,
        });
        this._pinnedLabel = new St.Label({
            text: _('PINNED'),
            style_class: 'ch-section-title',
        });
        this._pinnedHeader.add_child(this._pinnedLabel);

        this._recentHeader = new St.BoxLayout({
            style_class: 'ch-section-header',
            x_expand: true,
        });
        this._recentLabel = new St.Label({
            text: _('RECENT'),
            style_class: 'ch-section-title',
        });
        this._recentHeader.add_child(this._recentLabel);

        this._pinnedSection = new PopupMenu.PopupMenuSection();
        this._pinnedSection.actor.add_style_class_name('ch-list-section');
        this._pinnedSection.actor.y_expand = false;
        this._pinnedSection.actor.y_align = Clutter.ActorAlign.START;
        this._pinnedDivider = new St.Widget({
            style_class: 'ch-divider',
            x_expand: true,
        });

        this._historySection = new PopupMenu.PopupMenuSection();
        this._historySection.actor.add_style_class_name('ch-list-section');
        this._historySection.actor.y_expand = false;
        this._historySection.actor.y_align = Clutter.ActorAlign.START;

        this._scrollContent = new St.BoxLayout({
            ...boxLayoutProps(true),
            style_class: 'ch-scroll-content',
            x_expand: true,
            y_expand: false,
            y_align: Clutter.ActorAlign.START,
        });
        this._listScroll = new St.ScrollView({
            style_class: 'ch-history-list ch-scroll-area',
            overlay_scrollbars: false,
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            y_expand: true,
        });
        this._listScroll.connect('leave-event', () => {
            for (const row of this._rows) {
                if (!row.hover && !row._actionsHasFocus) {
                    row._keyboardFocused = false;
                    if (row.active)
                        row.active = false;
                    syncRowActionsVisibility(row, row._prefs);
                }
            }
        });
        this._listScroll.add_child(this._scrollContent);
        this._historyDivider = new St.Widget({
            style_class: 'ch-divider',
            x_expand: true,
        });

        if (this._prefs.pinnedAtBottom) {
            this._scrollContent.add_child(this._recentHeader);
            this._scrollContent.add_child(this._historySection.actor);
            this._scrollContent.add_child(this._pinnedDivider);
            this._scrollContent.add_child(this._pinnedHeader);
            this._scrollContent.add_child(this._pinnedSection.actor);
        } else {
            this._scrollContent.add_child(this._pinnedHeader);
            this._scrollContent.add_child(this._pinnedSection.actor);
            this._scrollContent.add_child(this._pinnedDivider);
            this._scrollContent.add_child(this._recentHeader);
            this._scrollContent.add_child(this._historySection.actor);
        }
        menuContainer(this.menu).add_child(this._listScroll);

        this._filterEmptyRow = new St.BoxLayout({
            style_class: 'ch-filter-empty-row',
            x_expand: true,
            y_expand: true,
            visible: false,
        });
        const filterEmptyBox = new St.BoxLayout({
            style_class: 'ch-filter-empty-box',
            ...boxLayoutProps(true),
            x_expand: true,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        filterEmptyBox.add_child(new St.Icon({
            icon_name: 'edit-find-symbolic',
            style_class: 'system-status-icon ch-filter-empty-icon',
            icon_size: 28,
            x_align: Clutter.ActorAlign.CENTER,
        }));
        filterEmptyBox.add_child(new St.Label({
            text: _('No matching entries'),
            style_class: 'ch-filter-empty-title',
            x_align: Clutter.ActorAlign.CENTER,
        }));
        this._filterEmptyRow.add_child(filterEmptyBox);
        menuContainer(this.menu).add_child(this._filterEmptyRow);

        this._footerRow = new St.BoxLayout({
            style_class: 'ch-footer-row',
            x_expand: true,
        });
        this._footerBar = new St.BoxLayout({
            style_class: 'ch-footer-bar',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        const footerBar = this._footerBar;

        this._privateBtn = new St.Button({
            style_class: 'ch-private-pill',
            can_focus: true,
            toggle_mode: true,
            checked: this._privateMode,
            accessible_name: _('Private mode'),
            y_align: Clutter.ActorAlign.CENTER,
        });
        const privatePillBox = new St.BoxLayout({
            style_class: 'ch-private-pill-box',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._privateIcon = createSymbolicIcon(
            this._privateMode ? 'ch-private-symbolic' : 'ch-shield-symbolic',
            'system-status-icon ch-footer-icon',
            14
        );
        privatePillBox.add_child(this._privateIcon);
        privatePillBox.add_child(new St.Label({
            text: _('Private'),
            style_class: 'ch-private-pill-label',
            y_align: Clutter.ActorAlign.CENTER,
        }));
        this._privateBtn.set_child(privatePillBox);
        this._privateBtn.connect('clicked', () => this._onPrivateModeChanged());
        footerBar.add_child(this._privateBtn);

        this._hintLabel = new St.Label({
            text: this._idleFooterText,
            style_class: 'ch-footer-hint',
            x_expand: true,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        footerBar.add_child(this._hintLabel);

        this._countdownLabel = new St.Label({
            text: '',
            style_class: 'ch-countdown-pill',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._resetTimerBtn = new St.Button({
            style_class: 'ch-footer-btn',
            can_focus: true,
            accessible_name: _('Reset timer'),
            child: createSymbolicIcon('ch-refresh-symbolic', 'system-status-icon', 14),
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._resetTimerBtn.connect('clicked', () => this._scheduleNextCleanup());

        this._prefsBtn = new St.Button({
            style_class: 'ch-footer-btn',
            can_focus: true,
            accessible_name: _('Settings'),
            child: createSymbolicIcon('ch-settings-symbolic', 'system-status-icon', 15),
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._prefsBtn.connect('clicked', () => {
            Promise.resolve(this._ctx.openPreferences())
                .catch(err => this._logError('failed to open preferences', err));
            this.menu.close();
        });

        this._clearBtn = new St.Button({
            style_class: 'ch-footer-btn ch-footer-btn-danger',
            can_focus: true,
            accessible_name: _('Clear history'),
            child: createSymbolicIcon('ch-trash-symbolic', 'system-status-icon', 15),
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._clearBtn.connect('clicked', () => this._requestClearAll(true));

        const wireFooterHint = btn => {
            btn.connect('notify::hover', () => this._setHoverHint(btn.hover ? btn.accessible_name : ''));
            btn.connect('key-focus-in', () => this._setHoverHint(btn.accessible_name));
            btn.connect('key-focus-out', () => this._setHoverHint(''));
        };
        wireFooterHint(this._resetTimerBtn);
        wireFooterHint(this._prefsBtn);
        wireFooterHint(this._clearBtn);

        footerBar.add_child(this._countdownLabel);
        footerBar.add_child(this._resetTimerBtn);
        footerBar.add_child(this._prefsBtn);
        footerBar.add_child(this._clearBtn);
        this._footerRow.add_child(footerBar);

        this._confirmBar = new St.BoxLayout({
            style_class: 'ch-confirm-bar',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        this._confirmLabel = new St.Label({
            text: _('Clear unpinned history?'),
            style_class: 'ch-confirm-label',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        const cancelClearBtn = new St.Button({
            label: _('Cancel'),
            style_class: 'ch-confirm-btn',
            can_focus: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        cancelClearBtn.connect('clicked', () => this._cancelInlineClear());
        const doClearBtn = new St.Button({
            label: _('Clear'),
            style_class: 'ch-confirm-btn ch-confirm-btn-danger',
            can_focus: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        doClearBtn.connect('clicked', () => {
            if (this._clearingHistory)
                return;
            this._clearingHistory = true;
            doClearBtn.reactive = false;
            if (this._searchInput?.mapped && this._searchInput?.reactive)
                global.stage.set_key_focus(this._searchInput);
            else if (this._listScroll?.mapped && this._listScroll?.reactive)
                global.stage.set_key_focus(this._listScroll);
            this._cancelInlineClear();
            this._idle(() => {
                try {
                    this._clearHistory(false);
                } finally {
                    this._clearingHistory = false;
                    if (doClearBtn && !doClearBtn.is_finalized?.())
                        doClearBtn.reactive = true;
                }
            });
        });
        this._confirmBar.add_child(this._confirmLabel);
        this._confirmBar.add_child(cancelClearBtn);
        this._confirmBar.add_child(doClearBtn);
        this._footerRow.add_child(this._confirmBar);

        menuContainer(this.menu).add_child(this._footerRow);

        this._emptyBox = new St.BoxLayout({
            style_class: 'ch-empty-state',
            y_expand: true,
            ...boxLayoutProps(true),
        });
        const emptyIcon = createSymbolicIcon('ch-clipboard-symbolic', 'system-status-icon ch-empty-icon', 48);
        emptyIcon.x_align = Clutter.ActorAlign.CENTER;
        this._emptyBox.add_child(emptyIcon);
        this._emptyBox.add_child(new St.Label({
            text: _('Clipboard is empty'),
            style_class: 'ch-empty-title',
            x_align: Clutter.ActorAlign.CENTER,
        }));
        this._emptyBox.add_child(new St.Label({
            text: _('Copied text and images will appear here'),
            style_class: 'ch-empty-subtitle',
            x_align: Clutter.ActorAlign.CENTER,
        }));

        items.forEach(item => this._insertRow(item));
        if (this._rows.length > 0)
            this._selectRow(this._rows[this._rows.length - 1], true);

        this._syncMenuVisibility();
    }

    _scrollAdjustment() {
        return this._listScroll?.vadjustment ?? this._listScroll?.vscroll?.adjustment ?? null;
    }

    _resetScroll() {
        const adj = this._scrollAdjustment();
        if (adj)
            adj.value = 0;
    }

    _syncSearchToggles() {
        if (!this._caseToggleBtn || !this._regexToggleBtn)
            return;
        this._caseToggleBtn.checked = Boolean(this._prefs.caseSensitive);
        if (this._prefs.caseSensitive)
            this._caseToggleBtn.add_style_class_name('ch-search-toggle-active');
        else
            this._caseToggleBtn.remove_style_class_name('ch-search-toggle-active');

        this._regexToggleBtn.checked = Boolean(this._prefs.useRegex);
        if (this._prefs.useRegex)
            this._regexToggleBtn.add_style_class_name('ch-search-toggle-active');
        else
            this._regexToggleBtn.remove_style_class_name('ch-search-toggle-active');
    }

    _setActiveFilter(id) {
        this._activeFilter = id;
        if (id !== 'tags')
            this._activeTagFilter = null;
        for (const [chipId, chip] of this._filterChips) {
            if (chipId === id)
                chip.add_style_class_name('ch-filter-chip-active');
            else
                chip.remove_style_class_name('ch-filter-chip-active');
        }
        this._syncTagSubRow();
        this._filterRows();
    }

    _syncTagSubRow() {
        if (!this._tagSubRow)
            return;
        this._tagSubRow.destroy_all_children();

        if (this._activeFilter !== 'tags') {
            this._tagSubRow.visible = false;
            return;
        }

        const uniqueTags = [...new Set(this._rows.map(r => r.item.tag).filter(Boolean))];
        if (uniqueTags.length === 0) {
            this._tagSubRow.visible = false;
            return;
        }

        if (uniqueTags.length > 1) {
            const allPill = new St.Button({
                label: _('All'),
                style_class: this._activeTagFilter === null ? 'ch-tag-sub-chip ch-tag-sub-chip-active' : 'ch-tag-sub-chip',
                can_focus: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            allPill.connect('clicked', () => {
                this._activeTagFilter = null;
                this._syncTagSubRow();
                this._filterRows();
            });
            this._tagSubRow.add_child(allPill);
        }

        for (const tag of uniqueTags) {
            const active = this._activeTagFilter === tag || (uniqueTags.length === 1 && this._activeTagFilter === null);
            const pill = new St.Button({
                label: tag,
                style_class: active ? 'ch-tag-sub-chip ch-tag-sub-chip-active' : 'ch-tag-sub-chip',
                can_focus: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            pill.connect('clicked', () => {
                this._activeTagFilter = this._activeTagFilter === tag ? null : tag;
                this._syncTagSubRow();
                this._filterRows();
            });
            this._tagSubRow.add_child(pill);
        }
        this._tagSubRow.visible = true;
    }

    _setHoverHint(text) {
        if (this._hintLabel)
            this._hintLabel.set_text(text || this._idleFooterText);
    }

    _cancelInlineClear() {
        this._confirmTimerId = this._cancelTimer(this._confirmTimerId);
        if (this._confirmBar)
            this._confirmBar.visible = false;
        if (this._footerBar)
            this._footerBar.visible = true;
    }

    _syncFilterChipVisibility() {
        if (!this._filterChips)
            return;

        const pinnedCount = this._rows.filter(r => r.item.pinned).length;
        const imagesCount = this._rows.filter(r => r.item.isImage).length;
        const tagsCount = this._rows.filter(r => Boolean(r.item.tag)).length;

        const labels = {
            all: _('All'),
            pinned: pinnedCount > 0 ? `${_('Pinned')} ${pinnedCount}` : _('Pinned'),
            images: imagesCount > 0 ? `${_('Images')} ${imagesCount}` : _('Images'),
            tags: tagsCount > 0 ? `${_('Tags')} ${tagsCount}` : _('Tags'),
        };
        const counts = {
            all: this._rows.length,
            pinned: pinnedCount,
            images: imagesCount,
            tags: tagsCount,
        };

        for (const [id, chip] of this._filterChips) {
            if (id === 'tags') {
                chip.visible = tagsCount > 0;
            } else {
                chip.visible = true;
            }
            chip.set_label(labels[id]);
            const enabled = id === 'all' || counts[id] > 0;
            chip.reactive = enabled;
            chip.opacity = enabled ? 255 : 115;
        }

        if (this._activeFilter !== 'all' && counts[this._activeFilter] === 0)
            this._setActiveFilter('all');
    }

    _hideChrome() {
        if (this._cancellable.is_cancelled())
            return;

        const container = menuContainer(this.menu);
        for (const actor of [
            this._privateBanner,
            this._searchRow,
            this._filterRow,
            this._tagSubRow,
            this._headerDivider,
            this._historyDivider,
            this._emptyBox,
        ]) {
            if (actor && container.contains(actor))
                container.remove_child(actor);
        }
    }

    _syncMenuVisibility(preserveScroll = false) {
        if (this._cancellable.is_cancelled())
            return;

        const container = menuContainer(this.menu);
        const hasItems = this._rows.length > 0;

        if (hasItems && container.contains(this._emptyBox))
            container.remove_child(this._emptyBox);

        const removeActor = actor => {
            if (actor && container.contains(actor))
                container.remove_child(actor);
        };

        removeActor(this._privateBanner);
        removeActor(this._searchRow);
        removeActor(this._filterRow);
        removeActor(this._tagSubRow);
        removeActor(this._headerDivider);
        removeActor(this._historyDivider);

        let topIdx = 0;
        if (hasItems && this._prefs.showSearch)
            container.insert_child_at_index(this._searchRow, topIdx++);

        if (hasItems) {
            this._syncFilterChipVisibility();
            container.insert_child_at_index(this._filterRow, topIdx++);
            container.insert_child_at_index(this._tagSubRow, topIdx++);
            container.insert_child_at_index(this._headerDivider, topIdx++);
        }

        if (this._privateMode && this._privateBanner)
            container.insert_child_at_index(this._privateBanner, topIdx++);

        if (this._listScroll)
            this._listScroll.visible = hasItems;

        if (!hasItems && !container.contains(this._emptyBox))
            container.insert_child_at_index(this._emptyBox, topIdx++);

        const showPrivate = Boolean(this._prefs.showPrivateToggle);
        const showPrefs = Boolean(this._prefs.showPrefs);
        const showClear = Boolean(this._prefs.showClear && hasItems);
        const hasFooter = showPrivate || showPrefs || showClear;

        this._privateBtn.visible = showPrivate;
        this._prefsBtn.visible = showPrefs;
        this._clearBtn.visible = showClear;
        this._footerRow.visible = hasFooter;

        if (hasFooter) {
            removeActor(this._footerRow);
            container.insert_child_at_index(this._footerRow, container.get_n_children());
            if (hasItems)
                container.insert_child_below(this._historyDivider, this._footerRow);
        }

        this._filterRows(!preserveScroll);
    }

    _filterRows(resetScroll = true) {
        const rawQuery = this._searchInput.get_text();
        if (this._searchClearBtn)
            this._searchClearBtn.visible = rawQuery.length > 0;

        let query = rawQuery;
        if (!this._prefs.caseSensitive)
            query = query.toLowerCase();

        const rows = this._allSectionRows();
        const matchesFilterChip = row => {
            switch (this._activeFilter) {
                case 'pinned':
                    return row.item.pinned;
                case 'images':
                    return row.item.isImage;
                case 'tags':
                    if (this._activeTagFilter)
                        return row.item.tag === this._activeTagFilter;
                    return Boolean(row.item.tag);
                default:
                    return true;
            }
        };

        let visibleCount = 0;

        if (query === '') {
            rows.forEach(row => {
                const match = matchesFilterChip(row);
                row.actor.visible = match;
                if (match)
                    visibleCount++;
            });
        } else {
            let matcher = null;
            if (this._prefs.useRegex) {
                try {
                    matcher = new RegExp(query, `m${this._prefs.caseSensitive ? '' : 'i'}`);
                } catch {
                    rows.forEach(row => {
                        row.actor.visible = false;
                    });
                    if (this._filterEmptyRow)
                        this._filterEmptyRow.visible = rows.length > 0 && !this._privateMode;
                    this._resetScroll();
                    return;
                }
            }

            rows.forEach(row => {
                if (!matchesFilterChip(row)) {
                    row.actor.visible = false;
                    return;
                }
                let text = row.rawText;
                let tag = row.item.tag || '';
                if (!this._prefs.caseSensitive) {
                    text = text.toLowerCase();
                    tag = tag.toLowerCase();
                }
                const match = matcher
                    ? matcher.test(text) || matcher.test(tag)
                    : text.includes(query) || tag.includes(query);
                row.actor.visible = match;
                if (match)
                    visibleCount++;
            });
        }

        const showEmptyFilter = rows.length > 0 && visibleCount === 0;
        if (this._filterEmptyRow)
            this._filterEmptyRow.visible = showEmptyFilter;

        if (rows.length > 0) {
            const isFilteredView = this._activeFilter !== 'all' || rawQuery.length > 0;
            for (const row of rows) {
                row._inPinnedSection = Boolean(row.item.pinned);
                row._isFiltered = isFilteredView;
                row._hidePinBadge = (this._activeFilter === 'pinned') ||
                    (this._activeFilter === 'all' && rawQuery.length === 0 && Boolean(row.item.pinned));
                syncRowActionsVisibility(row, row._prefs);
            }

            const visiblePinned = this._pinnedSection._getMenuItems().filter(r => r.actor.visible).length;
            const visibleHistory = this._historySection._getMenuItems().filter(r => r.actor.visible).length;
            const hasVisiblePinned = visiblePinned > 0;
            const hasVisibleHistory = visibleHistory > 0;
            const showHeaders = this._activeFilter === 'all' && rawQuery.length === 0 && hasVisiblePinned && hasVisibleHistory;
            if (this._listScroll)
                this._listScroll.visible = !showEmptyFilter;
            if (this._pinnedHeader)
                this._pinnedHeader.visible = !showEmptyFilter && showHeaders;
            if (this._pinnedSection?.actor)
                this._pinnedSection.actor.visible = !showEmptyFilter && hasVisiblePinned;
            if (this._recentHeader)
                this._recentHeader.visible = !showEmptyFilter && showHeaders;
            if (this._historySection?.actor)
                this._historySection.actor.visible = !showEmptyFilter && hasVisibleHistory;
            if (this._pinnedLabel)
                this._pinnedLabel.set_text(_('PINNED'));
            if (this._recentLabel)
                this._recentLabel.set_text(_('RECENT'));
            if (this._pinnedDivider)
                this._pinnedDivider.visible = !showEmptyFilter && showHeaders;
        }

        if (resetScroll)
            this._resetScroll();
    }

    _refreshRowVisuals(row) {
        const { item } = row;
        if (item.isText) {
            const raw = item.text();
            row.label.set_text(formatPreviewText(raw, 200));
            applyBidiAndEllipsize(row.label, raw);
            syncRowColorSwatch(row);
        } else if (item.isImage) {
            this._store.loadThumbnail(item).then(thumb => {
                if (this._cancellable.is_cancelled() || !row.thumbFrame)
                    return;

                if (thumb?.path && GLib.file_test(thumb.path, GLib.FileTest.EXISTS)) {
                    const uri = GLib.filename_to_uri(thumb.path, null);
                    row.thumbFrame.set_child(null);
                    row.thumbFrame.set_style(
                        `background-image: url("${uri}"); background-size: cover; background-position: top center;`
                    );
                } else {
                    row.thumbFrame.set_style(null);
                    row.thumbFrame.set_child(new St.Icon({
                        icon_name: 'image-x-generic-symbolic',
                        style_class: 'system-status-icon ch-thumb-fallback',
                        icon_size: 18,
                    }));
                }

                const formatLabel = thumb?.formatName || formatImageMime(item.mime);
                const sizeLabel = formatByteSize(thumb?.bytesSize);
                const timeLabel = formatRelativeTime(item.timestamp);
                const titleText = thumb?.width > 0 && thumb?.height > 0
                    ? `${thumb.width} × ${thumb.height}`
                    : formatLabel;
                const metaParts = [formatLabel, sizeLabel, timeLabel].filter(Boolean);
                row.imageTitle?.set_text(titleText);
                row.imageMeta?.set_text(metaParts.join(' • '));
            }).catch(err => {
                this._logError('failed to render row thumbnail', err);
                row.thumbFrame?.set_style(null);
                row.thumbFrame?.set_child(new St.Icon({
                    icon_name: 'image-x-generic-symbolic',
                    style_class: 'system-status-icon ch-thumb-fallback',
                    icon_size: 18,
                }));
            });
        }
    }

    _focusAdjacentRow(row) {
        const idx = this._rows.indexOf(row);
        if (this._rows.length <= 1) {
            this._privateBtn?.grab_key_focus();
            return;
        }

        for (let i = idx - 1; i >= 0; i--) {
            if (this._rows[i].actor.visible) {
                this._rows[i].actor.grab_key_focus();
                return;
            }
        }

        const next = this._rows[idx + 1];
        if (next?.actor.visible)
            next.actor.grab_key_focus();
        else if (this._privateBtn)
            this._privateBtn.grab_key_focus();
    }

    _insertRow(item, select = false, syncClipboard = false, appendOldest = false) {
        const row = createEntryRow({
            item,
            prefs: this._prefs,
            menu: this.menu,
            getScrollView: () => this._listScroll,
            handlers: {
                onHoverHint: text => this._setHoverHint(text),
                onQuickLook: (target, reopen) => {
                    this.menu.close();
                    openQuickLook({
                        text: target.item.text(),
                        onDone: () => {
                            if (reopen) {
                                this._pendingFocusRow = target;
                                this.menu.open();
                            }
                        },
                    });
                },
                onActivate: target => this._activateRow(target),
                onPaste: target => this._pasteRow(target),
                onPin: (target, fromKeyboard) => {
                    if (fromKeyboard)
                        this._focusAdjacentRow(target);
                    this._togglePin(target);
                },
                onDelete: (target, fromKeyboard) => this._deleteRow(target, fromKeyboard),
                onTag: target => this._openTagSheet(target),
                onEdit: (target, reopen) => {
                    if (reopen)
                        this.menu.close();
                    openEditPrompt({
                        initialText: target.item.text(),
                        onSave: nextText => {
                            target.item.replaceText(nextText);
                            target.rawText = nextText;
                            this._refreshRowVisuals(target);
                            this._persistRows();
                            if (target.selected)
                                this._writeClipboard(target.item);
                        },
                        onDone: () => {
                            if (reopen) {
                                this._pendingFocusRow = target;
                                this.menu.open();
                            }
                        },
                    });
                },
                onPreview: (target, reopen) => {
                    this.menu.close();
                    this._lightbox.open(this._store, target.item, reopen ? () => {
                        this._pendingFocusRow = target;
                        this.menu.open();
                    } : null);
                },
            },
        });

        this._refreshRowVisuals(row);
        if (appendOldest)
            this._rows.unshift(row);
        else
            this._rows.push(row);

        const section = item.pinned ? this._pinnedSection : this._historySection;
        section.addMenuItem(row, appendOldest ? undefined : 0);

        if (select) {
            this._selectRow(row, syncClipboard);
        } else {
            row.actor.remove_style_class_name('ch-row-active');
        }

        this._syncMenuVisibility();
    }

    _activateRow(row) {
        if (this._prefs.pasteImmediately) {
            this._markSelectedAndClose(row, false);
            this._pasteRow(row);
        } else {
            this._markSelectedAndClose(row, true);
        }
    }

    _closeTagSheet(focusRow = null) {
        if (this._tagSheet) {
            this._tagSheet.destroy();
            this._tagSheet = null;
        }
        if (this._listScroll && !this._listScroll.is_finalized?.())
            this._listScroll.visible = true;
        this._syncMenuVisibility();
        if (focusRow && !focusRow.is_finalized?.() && focusRow.actor?.mapped && focusRow.actor?.reactive)
            global.stage.set_key_focus(focusRow.actor);
        else if (this._searchInput?.mapped && this._searchInput?.reactive)
            global.stage.set_key_focus(this._searchInput);
    }

    _openTagSheet(target) {
        if (!target || target.is_finalized?.())
            return;
        this._closeTagSheet(null);

        const sheet = new St.BoxLayout({
            ...boxLayoutProps(true),
            style_class: 'ch-tag-sheet',
            x_expand: true,
            y_expand: true,
        });
        this._tagSheet = sheet;

        const title = new St.Label({
            text: _('Edit tag'),
            style_class: 'ch-tag-sheet-title',
        });
        sheet.add_child(title);

        const entry = new St.Entry({
            text: target.item.tag ?? '',
            hint_text: _('Enter tag name...'),
            style_class: 'ch-search-entry ch-tag-entry',
            can_focus: true,
            x_expand: true,
        });
        sheet.add_child(entry);

        const chipsWrap = new St.BoxLayout({
            style_class: 'ch-tag-chips-row',
            x_expand: true,
        });
        sheet.add_child(chipsWrap);

        const saveTag = (value = entry.get_text()) => {
            const nextTag = (value ?? '').trim();
            if (target && !target.is_finalized?.()) {
                target.item.tag = nextTag;
                syncRowTagPill(target);
                this._persistRows();
            }
            this._closeTagSheet(target);
        };

        const existingTags = Array.from(new Set(
            this._rows.map(r => r.item.tag?.trim()).filter(Boolean)
        )).sort((a, b) => a.localeCompare(b));

        const renderChips = () => {
            chipsWrap.destroy_all_children();
            const q = entry.get_text().trim().toLowerCase();
            const filtered = q ? existingTags.filter(t => t.toLowerCase().includes(q)) : existingTags;
            chipsWrap.visible = filtered.length > 0;
            for (const tag of filtered.slice(0, 12)) {
                const chip = new St.Button({
                    label: tag,
                    style_class: 'ch-filter-chip',
                    can_focus: true,
                });
                chip.connect('clicked', () => saveTag(tag));
                chipsWrap.add_child(chip);
            }
        };
        renderChips();

        entry.clutter_text.connect('text-changed', renderChips);
        entry.clutter_text.connect('activate', () => saveTag());
        entry.clutter_text.connect('key-press-event', (_actor, event) => {
            const sym = event.get_key_symbol();
            if (sym === Clutter.KEY_Return || sym === Clutter.KEY_KP_Enter) {
                saveTag();
                return Clutter.EVENT_STOP;
            }
            if (sym === Clutter.KEY_Escape) {
                this._closeTagSheet(target);
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });

        const actions = new St.BoxLayout({
            style_class: 'ch-tag-sheet-actions',
            x_expand: true,
        });

        if (target.item.tag) {
            const removeBtn = new St.Button({
                label: _('Remove'),
                style_class: 'ch-confirm-btn ch-confirm-btn-danger',
                can_focus: true,
            });
            removeBtn.connect('clicked', () => saveTag(''));
            actions.add_child(removeBtn);
        }

        actions.add_child(new St.Widget({ x_expand: true }));

        const cancelBtn = new St.Button({
            label: _('Cancel'),
            style_class: 'ch-confirm-btn',
            can_focus: true,
        });
        cancelBtn.connect('clicked', () => this._closeTagSheet(target));
        actions.add_child(cancelBtn);

        const saveBtn = new St.Button({
            label: _('Save'),
            style_class: 'ch-confirm-btn ch-tag-save-btn',
            can_focus: true,
        });
        saveBtn.connect('clicked', () => saveTag());
        actions.add_child(saveBtn);

        sheet.add_child(actions);

        if (this._listScroll)
            this._listScroll.visible = false;
        const container = menuContainer(this.menu);
        const idx = this._listScroll ? container.get_children().indexOf(this._listScroll) : -1;
        if (idx >= 0)
            container.insert_child_at_index(sheet, idx);
        else
            container.add_child(sheet);

        this._idle(() => {
            if (!sheet.is_finalized?.() && entry.clutter_text?.mapped) {
                global.stage.set_key_focus(entry.clutter_text);
                const len = entry.get_text().length;
                if (len > 0)
                    entry.clutter_text.set_selection(0, len);
            }
        });
    }

    _togglePin(row) {
        if (!row || row.is_finalized?.() || row._togglingPin || row._deleting)
            return;
        row._togglingPin = true;
        row.remove_all_transitions?.();
        row.actionsBox?.remove_all_transitions?.();
        this._idle(() => {
            if (!row || row.is_finalized?.())
                return;
            row._togglingPin = false;
            row.item.pinned = !row.item.pinned;
            this._promoteRow(row);
            this._persistRows();
            this._syncMenuVisibility();
        });
    }

    _moveFocusAwayFromRow(row, focusNext) {
        const focus = global.stage.key_focus;
        const focusInRow = Boolean(
            focus && (focus === row || focus === row.actor || row.contains(focus) || row.actor?.contains(focus))
        );
        if (!focusInRow)
            return;

        if (focusNext) {
            this._focusAdjacentRow(row);
            const newFocus = global.stage.key_focus;
            if (newFocus && newFocus !== focus)
                return;
        }

        global.stage.set_key_focus(null);
    }

    _resetRowDeleteConfirm(row) {
        if (!row || row.is_finalized?.())
            return;
        row._confirmTimerId = this._cancelTimer(row._confirmTimerId);
        row._confirmingDelete = false;
        if (row.deleteBtn && !row.deleteBtn.is_finalized?.()) {
            row.deleteBtn.remove_style_class_name('ch-confirm-pill-btn');
            const icon = row.deleteBtn.get_child();
            if (icon && row._deleteIconName)
                icon.icon_name = row._deleteIconName;
        }
        this._hintLabel?.set_text(this._idleFooterText);
    }

    _deleteRow(row, focusNext) {
        if (!row || row.is_finalized?.() || row._deleting)
            return;

        if (row.item.pinned && this._prefs.confirmPinnedDelete && !row._confirmingDelete) {
            row._confirmingDelete = true;
            if (row.deleteBtn && !row.deleteBtn.is_finalized?.()) {
                const icon = row.deleteBtn.get_child();
                if (icon) {
                    row._deleteIconName = icon.icon_name || 'user-trash-symbolic';
                    icon.icon_name = 'object-select-symbolic';
                }
                row.deleteBtn.add_style_class_name('ch-confirm-pill-btn');
            }
            this._hintLabel?.set_text(_('Click ✓ to delete pinned'));
            row._confirmTimerId = this._cancelTimer(row._confirmTimerId);
            row._confirmTimerId = this._after(3000, () => this._resetRowDeleteConfirm(row));
            return;
        }

        row._confirmTimerId = this._cancelTimer(row._confirmTimerId);
        row._confirmingDelete = false;
        this._hintLabel?.set_text(this._idleFooterText);
        row._deleting = true;
        if (row.deleteBtn && !row.deleteBtn.is_finalized?.())
            row.deleteBtn.reactive = false;
        row.remove_all_transitions?.();
        row.actionsBox?.remove_all_transitions?.();
        this._moveFocusAwayFromRow(row, focusNext);

        this._idle(() => {
            if (!row || row.is_finalized?.())
                return;
            this._removeRow(row, true);
        });
    }

    _requestClearAll(_inline = false) {
        if (!this._prefs.confirmClear) {
            if (this._clearingHistory)
                return;
            this._clearingHistory = true;
            this._idle(() => {
                try {
                    this._clearHistory(false);
                } finally {
                    this._clearingHistory = false;
                }
            });
            return;
        }

        if (this._confirmBar && this._footerBar) {
            const count = this._historySection._getMenuItems().filter(
                row => !this._prefs.keepActiveOnClear || !row.selected
            ).length;
            this._confirmLabel.set_text(
                count > 0 ? _('Clear %d items?').replace('%d', String(count)) : _('Clear unpinned history?')
            );
            this._footerBar.visible = false;
            this._confirmBar.visible = true;
            this._confirmTimerId = this._cancelTimer(this._confirmTimerId);
            this._confirmTimerId = this._after(4000, () => this._cancelInlineClear());
        }
    }

    _clearHistory(automatic) {
        const targets = this._historySection._getMenuItems().filter(
            row => !this._prefs.keepActiveOnClear || !row.selected
        );

        targets.forEach(row => this._removeRow(row, true, true));
        if (targets.length > 0) {
            this._persistRows();
            this._syncMenuVisibility();
        }

        if (this._prefs.notifyClear) {
            this._notify(automatic
                ? _('Clipboard history cleared automatically')
                : _('Clipboard history cleared'));
        }
    }

    _removeRow(row, clearIfSelected, deferPersist = false) {
        const adj = this._scrollAdjustment();
        const savedScroll = adj ? adj.value : null;
        const idx = this._rows.indexOf(row);
        if (idx !== -1)
            this._rows.splice(idx, 1);

        if (clearIfSelected && row.selected)
            this._emptyClipboard();

        row.destroy();

        if (row.item.isImage)
            this._store.removeBlob(row.item);

        if (deferPersist)
            return;

        this._persistRows();
        this._syncMenuVisibility(true);
        if (savedScroll !== null && adj && !adj.is_finalized?.()) {
            this._idle(() => {
                if (adj && !adj.is_finalized?.())
                    adj.value = Math.min(savedScroll, Math.max(0, adj.upper - adj.page_size));
            });
        }
    }

    _pruneOverflow() {
        const unpinned = this._rows.filter(row => !row.item.pinned);
        const excess = unpinned.length - this._prefs.historyLimit;
        if (excess <= 0)
            return;

        unpinned.slice(0, excess).forEach(row => this._removeRow(row, false, true));
        this._persistRows();
        this._syncMenuVisibility();
    }

    _markSelected(row, writeToClipboard = true) {
        for (const candidate of this._rows) {
            if (candidate === row && row.rawText) {
                candidate.actor.add_style_class_name('ch-row-active');
                candidate.selected = true;
                if (writeToClipboard)
                    this._writeClipboard(row.item);
            } else {
                candidate.actor.remove_style_class_name('ch-row-active');
                candidate.selected = false;
            }
        }
    }

    _selectRow(row, writeToClipboard = true) {
        this._markSelected(row, writeToClipboard);
        this._renderPanelPreview(row.item);
    }

    _reorderPinnedSection() {
        if (!this._scrollContent || this._scrollContent.is_finalized?.())
            return;

        const children = [
            this._pinnedHeader,
            this._pinnedSection?.actor,
            this._pinnedDivider,
            this._recentHeader,
            this._historySection?.actor,
        ];
        for (const child of children) {
            if (child && this._scrollContent.contains(child))
                this._scrollContent.remove_child(child);
        }

        const ordered = this._prefs.pinnedAtBottom
            ? [this._recentHeader, this._historySection?.actor, this._pinnedDivider, this._pinnedHeader, this._pinnedSection?.actor]
            : [this._pinnedHeader, this._pinnedSection?.actor, this._pinnedDivider, this._recentHeader, this._historySection?.actor];

        for (const child of ordered) {
            if (child)
                this._scrollContent.add_child(child);
        }
        this._syncMenuVisibility(true);
    }

    _markSelectedAndClose(row, writeToClipboard) {
        this._markSelected(row, writeToClipboard);
        if (this._prefs.pasteImmediately && this._prefs.promoteOnSelect && !row.item.pinned)
            this._promoteWhenClosed(row);
        row.menu.close(this._prefs.pasteImmediately ? BoxPointer.PopupAnimation.NONE : BoxPointer.PopupAnimation.FULL);
    }

    async _processPendingImport() {
        const dir = this._ctx.settings.get_string(SchemaKey.PENDING_IMPORT_DIR);
        if (!dir)
            return;

        try {
            const imported = await this._store.loadArchiveDir(dir);
            if (this._cancellable.is_cancelled())
                return;

            const existing = new Map(this._rows.map(row => [row.item.text(), row]));
            const seen = new Set();

            for (const item of imported.reverse()) {
                const key = item.text();
                const match = existing.get(key);
                if (match) {
                    if (item.pinned && !match.item.pinned)
                        this._togglePin(match);
                } else if (!seen.has(key)) {
                    seen.add(key);
                    this._insertRow(item, false, false, true);
                }
            }

            this._persistRows();
            this._pruneOverflow();
        } catch (err) {
            this._logError('failed to import archive', err);
        } finally {
            this._ctx.settings.set_string(SchemaKey.PENDING_IMPORT_DIR, '');
        }
    }

    _persistRows(extraItem = null) {
        const list = this._rows.map(row => row.item);
        if (extraItem)
            list.push(extraItem);

        const filtered = this._prefs.persistPinnedOnly
            ? list.filter(item => item.pinned)
            : list;
        this._store.saveAll(filtered);
    }

    _attachSelectionWatcher() {
        this._selectionObj = Shell.Global.get().get_display().get_selection();
        this._selectionId = this._selectionObj.connect('owner-changed', (_sel, type) => {
            if (type === Meta.SelectionType.SELECTION_CLIPBOARD)
                this._syncFromClipboard();
        });
    }

    _detachSelectionWatcher() {
        if (this._selectionId && this._selectionObj) {
            this._selectionObj.disconnect(this._selectionId);
            this._selectionId = 0;
        }
        this._selectionObj = null;
    }

    async _syncFromClipboard() {
        if (this._privateMode || this._cancellable.is_cancelled())
            return;

        const focused = Shell.Global.get().display.focusWindow;
        const wmClass = focused?.get_wm_class();
        if (wmClass && this._prefs.ignoredApps.includes(wmClass))
            return;

        if (this._syncing)
            return;
        this._syncing = true;

        try {
            const item = await this._readClipboard();
            if (this._cancellable.is_cancelled() || !item)
                return;

            if (this._prefs.trimWhitespace && item.isText)
                item.replaceText(item.text().trim());

            for (const row of this._rows) {
                if (row.item.matches(item)) {
                    this._selectRow(row, false);
                    if (!row.item.pinned && this._prefs.promoteOnSelect)
                        this._promoteWhenClosed(row);
                    return;
                }
            }

            this._persistRows(item);
            this._insertRow(item, true, false);
            this._pruneOverflow();

            if (this._prefs.notifyCopy) {
                this._notify(_('Copied to clipboard'), notif => {
                    notif.addAction(_('Cancel'), () => this._undoLatestCopy());
                });
            }
            this._flashPanelIcon();
        } catch (err) {
            this._logError('clipboard sync failed', err);
        } finally {
            this._syncing = false;
        }
    }

    _promoteRow(row) {
        this._removeRow(row, false);
        this._insertRow(row.item, row.selected, false);
        this._persistRows();
    }

    _promoteWhenClosed(row) {
        if (!this.menu.isOpen && !menuContainer(this.menu).visible) {
            this._promoteRow(row);
            return;
        }

        this._pendingPromote.push(row.item);
        if (this._promoteOnCloseId)
            return;

        this._promoteOnCloseId = this.menu.connect('menu-closed', () => {
            this.menu.disconnect(this._promoteOnCloseId);
            this._promoteOnCloseId = 0;

            const queue = this._pendingPromote;
            this._pendingPromote = [];
            for (const item of queue) {
                const match = this._rows.find(r => r.item === item);
                if (match && !match.item.pinned)
                    this._promoteRow(match);
            }
        });
    }

    _activeRow() {
        return this._rows.find(row => row.selected);
    }

    _allSectionRows() {
        return this._historySection._getMenuItems().concat(this._pinnedSection._getMenuItems());
    }

    _initAutoClear() {
        this._readPrefs();
        const { settings } = this._ctx;

        if (this._intervalMinutesId) {
            settings.disconnect(this._intervalMinutesId);
            this._intervalMinutesId = 0;
        }
        if (this._intervalEnabledId) {
            settings.disconnect(this._intervalEnabledId);
            this._intervalEnabledId = 0;
        }
        this._cleanupTimerId = this._cancelTimer(this._cleanupTimerId);

        this._intervalMinutesId = settings.connect(
            `changed::${SchemaKey.AUTO_CLEAR_MINUTES}`,
            (_s, key) => this._onAutoClearSettingChanged(key)
        );
        this._intervalEnabledId = settings.connect(
            `changed::${SchemaKey.AUTO_CLEAR_ENABLED}`,
            (_s, key) => this._onAutoClearSettingChanged(key)
        );

        if (!this._prefs.autoClearEnabled) {
            this._refreshCountdown();
            return;
        }

        const nowSec = Math.ceil(Date.now() / 1000);
        if (this._prefs.nextAutoClear === -1) {
            this._scheduleNextCleanup();
        } else if (this._prefs.nextAutoClear < nowSec) {
            this._clearHistory(true);
            this._scheduleNextCleanup();
        } else {
            this._countdownTimerId = this._cancelTimer(this._countdownTimerId);
            const delayMs = (this._prefs.nextAutoClear - nowSec) * 1000;
            this._cleanupTimerId = this._after(delayMs, () => {
                this._clearHistory(true);
                this._scheduleNextCleanup();
            });
            this._countdownTimerId = this._every(1000, () => {
                this._refreshCountdown();
                return true;
            });
        }
    }

    _onAutoClearSettingChanged(key) {
        this._readPrefs();
        if (key === SchemaKey.AUTO_CLEAR_MINUTES) {
            this._scheduleNextCleanup();
        } else if (key === SchemaKey.AUTO_CLEAR_ENABLED) {
            this._stopAutoClear();
            if (this._prefs.autoClearEnabled)
                this._initAutoClear();
        }
    }

    _scheduleNextCleanup() {
        this._readPrefs();
        this._countdownTimerId = this._cancelTimer(this._countdownTimerId);
        this._cleanupTimerId = this._cancelTimer(this._cleanupTimerId);

        if (!this._prefs.autoClearEnabled) {
            this._stopAutoClear();
            return;
        }

        const nowSec = Math.ceil(Date.now() / 1000);
        const targetSec = nowSec + this._prefs.autoClearMinutes * 60;
        this._ctx.settings.set_int(SchemaKey.NEXT_AUTO_CLEAR_EPOCH, targetSec);
        this._prefs.nextAutoClear = targetSec;

        this._refreshCountdown();
        this._countdownTimerId = this._every(1000, () => {
            this._refreshCountdown();
            return true;
        });
        this._cleanupTimerId = this._after((targetSec - nowSec) * 1000, () => {
            this._clearHistory(true);
            this._scheduleNextCleanup();
        });
    }

    _stopAutoClear() {
        this._cleanupTimerId = this._cancelTimer(this._cleanupTimerId);
        this._countdownTimerId = this._cancelTimer(this._countdownTimerId);
        this._refreshCountdown();
        this._ctx.settings.set_int(SchemaKey.NEXT_AUTO_CLEAR_EPOCH, -1);
    }

    _refreshCountdown() {
        this._readPrefs();
        const active = this._prefs.autoClearEnabled;
        this._resetTimerBtn.visible = active;
        this._countdownLabel.visible = active;
        if (!active)
            return;

        const remaining = this._prefs.nextAutoClear - Math.ceil(Date.now() / 1000);
        if (remaining <= 0) {
            this._countdownLabel.set_text('');
            return;
        }

        const h = Math.floor(remaining / 3600);
        const m = Math.floor((remaining % 3600) / 60);
        const s = Math.floor(remaining % 60);
        const parts = [];
        if (h > 0)
            parts.push(`${h}h`);
        if (m > 0)
            parts.push(`${m}m`);
        parts.push(`${s}s`);
        this._countdownLabel.set_text(parts.join(' '));
    }

    _destroyNotifSource() {
        this._notifSource?.destroy();
        this._notifSource = null;
    }

    _undoLatestCopy() {
        if (this._rows.length >= 2) {
            const previous = this._rows[this._rows.length - 2];
            this._writeClipboard(previous.item);
            previous.actor.add_style_class_name('ch-row-active');
            previous.selected = true;
        } else {
            this._emptyClipboard();
        }
        const latest = this._rows[this._rows.length - 1];
        if (latest)
            this._removeRow(latest, false);
    }

    _notify(message, customize = null) {
        const dnd = !Main.panel.statusArea.dateMenu?._indicator?._settings?.get_boolean('show-banners');
        if (this._privateMode || dnd)
            return;

        if (!this._notifSource) {
            this._notifSource = createNotificationSource('Clipboard Hub', PANEL_ICON);
            this._notifSource.connect('destroy', () => {
                this._notifSource = null;
            });
            Main.messageTray.add(this._notifSource);
        }

        let notif;
        if (this._notifSource.count === 0) {
            notif = createNotification(this._notifSource, 'Clipboard Hub', message);
        } else {
            notif = this._notifSource.notifications[0];
            updateNotificationBody(notif, 'Clipboard Hub', message);
        }

        customize?.(notif);
        pushNotification(this._notifSource, notif);
    }

    _onPrivateModeChanged() {
        this._privateMode = this._privateBtn.checked;
        if (this._privateMode)
            this._privateBtn.add_style_class_name('ch-private-pill-active');
        else
            this._privateBtn.remove_style_class_name('ch-private-pill-active');

        if (this._privateIcon) {
            this._privateIcon.gicon = getSymbolicGicon(
                this._privateMode ? 'ch-private-symbolic' : 'ch-shield-symbolic'
            );
        }

        this._panelIcon.gicon = getSymbolicGicon(
            this._privateMode ? 'ch-clipboard-private-symbolic' : 'ch-clipboard-symbolic'
        );

        if (!this._privateMode) {
            const active = this._activeRow();
            if (active)
                this._selectRow(active, true);
            else
                this._emptyClipboard();

            this._readClipboard().then(item => {
                if (!this._cancellable.is_cancelled() && item)
                    this._renderPanelPreview(item);
            }).catch(err => this._logError('failed to restore preview', err));

            this._panelBox.remove_style_class_name('ch-private');
        } else {
            this._panelBox.add_style_class_name('ch-private');
            this._renderPanelPreview(null);
        }

        this._syncMenuVisibility();
    }

    _readPrefs() {
        const s = this._ctx.settings;
        this._prefs = {
            historyLimit: s.get_int(SchemaKey.HISTORY_LIMIT),
            menuPreviewChars: s.get_int(SchemaKey.MENU_PREVIEW_CHARS),
            persistPinnedOnly: s.get_boolean(SchemaKey.PERSIST_PINNED_ONLY),
            allowDelete: s.get_boolean(SchemaKey.ALLOW_DELETE),
            promoteOnSelect: s.get_boolean(SchemaKey.PROMOTE_ON_SELECT),
            notifyCopy: s.get_boolean(SchemaKey.NOTIFY_COPY),
            notifyCycle: s.get_boolean(SchemaKey.NOTIFY_CYCLE),
            notifyClear: s.get_boolean(SchemaKey.NOTIFY_CLEAR),
            confirmClear: s.get_boolean(SchemaKey.CONFIRM_CLEAR),
            confirmPinnedDelete: s.get_boolean(SchemaKey.CONFIRM_PINNED_DELETE),
            shortcutsEnabled: s.get_boolean(SchemaKey.SHORTCUTS_ENABLED),
            panelPreviewChars: s.get_int(SchemaKey.PANEL_PREVIEW_CHARS),
            displayMode: s.get_int(SchemaKey.PANEL_DISPLAY_MODE),
            clearOnStartup: s.get_boolean(SchemaKey.CLEAR_ON_STARTUP),
            pasteImmediately: s.get_boolean(SchemaKey.PASTE_IMMEDIATELY),
            hideArrow: s.get_boolean(SchemaKey.HIDE_PANEL_ARROW),
            blinkOnCopy: s.get_boolean(SchemaKey.BLINK_ON_COPY),
            trimWhitespace: s.get_boolean(SchemaKey.TRIM_WHITESPACE),
            keepActiveOnClear: s.get_boolean(SchemaKey.KEEP_ACTIVE_ON_CLEAR),
            showPaste: s.get_boolean(SchemaKey.SHOW_PASTE_ACTION),
            pinnedAtBottom: s.get_boolean(SchemaKey.PINNED_AT_BOTTOM),
            storeImages: s.get_boolean(SchemaKey.STORE_IMAGES),
            ignoredApps: s.get_strv(SchemaKey.IGNORED_APPS),
            autoClearEnabled: s.get_boolean(SchemaKey.AUTO_CLEAR_ENABLED),
            autoClearMinutes: s.get_int(SchemaKey.AUTO_CLEAR_MINUTES),
            nextAutoClear: s.get_int(SchemaKey.NEXT_AUTO_CLEAR_EPOCH),
            caseSensitive: s.get_boolean(SchemaKey.SEARCH_CASE_SENSITIVE),
            useRegex: s.get_boolean(SchemaKey.SEARCH_USE_REGEX),
            popupAtPointer: s.get_boolean(SchemaKey.POPUP_AT_POINTER),
            showSearch: s.get_boolean(SchemaKey.SHOW_SEARCH),
            showPrivateToggle: s.get_boolean(SchemaKey.SHOW_PRIVATE_TOGGLE),
            showPrefs: s.get_boolean(SchemaKey.SHOW_PREFS_ACTION),
            showClear: s.get_boolean(SchemaKey.SHOW_CLEAR_ACTION),
            showDelete: s.get_boolean(SchemaKey.SHOW_DELETE_ACTION),
            showTag: s.get_boolean(SchemaKey.SHOW_TAG_ACTION),
            showPin: s.get_boolean(SchemaKey.SHOW_PIN_ACTION),
            showEdit: s.get_boolean(SchemaKey.SHOW_EDIT_ACTION),
            showPreview: s.get_boolean(SchemaKey.SHOW_PREVIEW_ACTION),
            rowActionsVisibility: s.get_string(SchemaKey.ROW_ACTIONS_VISIBILITY) || 'hover',
        };
    }

    async _onPrefsChanged(key) {
        try {
            if (key === SchemaKey.PENDING_IMPORT_DIR) {
                if (this._historyReady)
                    await this._processPendingImport();
                return;
            }

            this._readPrefs();

            const numericKeys = new Set([
                SchemaKey.HISTORY_LIMIT,
                SchemaKey.MAX_CACHE_SIZE_MB,
                SchemaKey.AUTO_CLEAR_MINUTES,
                SchemaKey.MENU_PREVIEW_CHARS,
                SchemaKey.PANEL_PREVIEW_CHARS,
            ]);

            if (numericKeys.has(key)) {
                this._prefsDebounceId = this._cancelTimer(this._prefsDebounceId);
                this._prefsDebounceId = this._after(150, () => {
                    this._pruneOverflow();
                    this._allSectionRows().forEach(row => {
                        this._refreshRowVisuals(row);
                        row._prefs = this._prefs;
                        syncRowActionsVisibility(row, this._prefs);
                    });
                    this._applyPanelLayout();
                    this._syncMenuVisibility();
                });
                return;
            }

            if (!this._prefs.showPrivateToggle && this._privateMode && this._privateBtn) {
                this._privateBtn.checked = false;
                this._onPrivateModeChanged();
            }

            if (key === SchemaKey.PINNED_AT_BOTTOM)
                this._reorderPinnedSection();

            this._syncSearchToggles();
            this._filterRows();
            this._pruneOverflow();

            this._allSectionRows().forEach(row => {
                this._refreshRowVisuals(row);
                row._prefs = this._prefs;
                syncRowActionsVisibility(row, this._prefs);
            });

            this._applyPanelLayout();
            this._renderPanelPreview(await this._readClipboard());

            if (this._prefs.shortcutsEnabled)
                this._registerShortcuts();
            else
                this._unregisterShortcuts();

            this._syncFooterTooltips?.();
            this._syncMenuVisibility();
        } catch (err) {
            this._logError('failed to apply preferences', err);
        }
    }

    _syncFooterTooltips() {
        const fmt = key => {
            if (!this._prefs?.shortcutsEnabled)
                return '';
            const arr = this._ctx?.settings?.get_strv(key);
            return arr?.[0] ? ` (${arr[0]})` : '';
        };
        if (this._privateBtn)
            this._privateBtn.accessible_name = `${_('Private mode')}${fmt(SchemaKey.SHORTCUT_PRIVATE_MODE)}`;
        if (this._clearBtn)
            this._clearBtn.accessible_name = `${_('Clear history')}${fmt(SchemaKey.SHORTCUT_CLEAR_HISTORY)}`;
    }

    _registerShortcuts() {
        this._unregisterShortcuts();
        const map = [
            [SchemaKey.SHORTCUT_CLEAR_HISTORY, () => this._requestClearAll()],
            [SchemaKey.SHORTCUT_PREV_ITEM, () => this._stepHistory(-1)],
            [SchemaKey.SHORTCUT_NEXT_ITEM, () => this._stepHistory(1)],
            [SchemaKey.SHORTCUT_TOGGLE_MENU, () => this._togglePopup()],
            [SchemaKey.SHORTCUT_PRIVATE_MODE, () => {
                if (this._privateBtn) {
                    this._privateBtn.checked = !this._privateBtn.checked;
                    this._onPrivateModeChanged();
                }
            }],
        ];
        for (const [key, handler] of map) {
            Main.wm.addKeybinding(
                key,
                this._ctx.settings,
                Meta.KeyBindingFlags.NONE,
                Shell.ActionMode.ALL,
                handler
            );
            this._shortcutKeys.push(key);
        }
    }

    _unregisterShortcuts() {
        this._shortcutKeys.forEach(key => Main.wm.removeKeybinding(key));
        this._shortcutKeys = [];
    }

    _applyPanelLayout() {
        const mode = this._prefs.displayMode;
        if (mode === 3) {
            this.hide();
        } else {
            this._panelIcon.visible = mode === 0 || mode === 2;
            const showPreview = mode === 1 || mode === 2;
            this._panelText.visible = showPreview;
            this._panelImage.visible = showPreview;
            this.show();
        }
        this._panelArrow.visible = !this._prefs.hideArrow;
    }

    _detachPrefs() {
        const { settings } = this._ctx;
        if (this._settingsId) {
            settings.disconnect(this._settingsId);
            this._settingsId = 0;
        }
        if (this._intervalMinutesId) {
            settings.disconnect(this._intervalMinutesId);
            this._intervalMinutesId = 0;
        }
        if (this._intervalEnabledId) {
            settings.disconnect(this._intervalEnabledId);
            this._intervalEnabledId = 0;
        }
        this._cleanupTimerId = this._cancelTimer(this._cleanupTimerId);
    }

    _stepHistory(delta) {
        if (this._privateMode)
            return;

        this._cycleTimerId = this._cancelTimer(this._cycleTimerId);
        const rows = this._allSectionRows();
        const current = rows.findIndex(r => r.selected);
        if (current === -1 || rows.length === 0)
            return;

        const next = (current + delta + rows.length) % rows.length;
        const target = rows[next];

        if (this._prefs.notifyCycle)
            this._notify(`${next + 1} / ${rows.length}: ${target.item.text()}`);

        if (this._prefs.promoteOnSelect) {
            this._selectRow(target, false);
            this._cycleTimerId = this._after(CYCLE_COMMIT_DELAY_MS, () => {
                this._cycleTimerId = 0;
                this._selectRow(target, true);
            });
        } else {
            this._selectRow(target, true);
        }
    }

    _togglePopup() {
        if (!this.menu.isOpen && this._prefs.popupAtPointer) {
            const [x, y] = global.get_pointer();
            this._pointerAnchor.set_position(x, y);
            this.menu.sourceActor = this._pointerAnchor;
        }
        this.menu.toggle();
    }

    _pasteRow(row) {
        this.menu.close(BoxPointer.PopupAnimation.NONE);
        if (global.stage.key_focus)
            global.stage.set_key_focus(null);
        const active = this._activeRow();
        this._suppressPanelUpdate = true;
        this._writeClipboard(row.item);

        this._after(100, () => {
            if (global.stage.key_focus)
                global.stage.set_key_focus(null);
            this._paste.triggerPaste();
            this._after(300, () => {
                this._suppressPanelUpdate = false;
                if (active?.item)
                    this._writeClipboard(active.item);
            });
        });
    }

    _emptyClipboard() {
        this._ctx.clipboard.set_text(CLIPBOARD, '');
        this._renderPanelPreview(null);
    }

    _writeClipboard(item) {
        this._ctx.clipboard.set_content(CLIPBOARD, item.mime, item.toBytes());
        this._renderPanelPreview(item);
    }

    async _readClipboard() {
        for (const mime of SUPPORTED_MIMES) {
            const item = await new Promise(resolve => {
                this._ctx.clipboard.get_content(CLIPBOARD, mime, (_cb, bytes) => {
                    if (bytes === null || bytes.get_size() === 0) {
                        resolve(null);
                        return;
                    }
                    const normalized = mime === 'UTF8_STRING' ? 'text/plain;charset=utf-8' : mime;
                    const entry = new HistoryItem(normalized, bytes.get_data(), false);
                    if (entry.isImage) {
                        const checksum = new GLib.Checksum(GLib.ChecksumType.SHA256);
                        checksum.update(bytes.get_data());
                        entry.hash = checksum.get_string();
                    }
                    resolve(entry);
                });
            });

            if (item) {
                if (!this._prefs.storeImages && item.isImage)
                    return null;
                if (this._prefs.storeImages && item.isImage) {
                    const isDup = item.hash && this._rows.some(
                        r => r.item.isImage && r.item.hash === item.hash
                    );
                    if (!isDup)
                        await this._store.persistBlob(item);
                }
                return item;
            }
        }
        return null;
    }
});
