import Clutter from 'gi://Clutter';
import St from 'gi://St';
import { gettext as _ } from 'resource:///org/gnome/shell/extensions/extension.js';

import { boxLayoutProps } from '../platform/shellCompat.js';
import { createSymbolicIcon } from './icons.js';

export function buildPrivateBanner() {
    const privateBanner = new St.BoxLayout({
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
    privateBanner.add_child(bannerBox);
    return privateBanner;
}

export function buildSearchRow({ onTextChanged, onClear, onToggleCase, onToggleRegex }) {
    const searchRow = new St.BoxLayout({
        style_class: 'ch-search-row',
        x_expand: true,
    });

    const searchShell = new St.BoxLayout({
        style_class: 'ch-search-shell',
        x_expand: true,
        y_align: Clutter.ActorAlign.CENTER,
    });
    searchShell.add_child(createSymbolicIcon('ch-search-symbolic', 'system-status-icon ch-search-icon', 14));

    const searchInput = new St.Entry({
        name: 'clipboardHubSearch',
        style_class: 'ch-search-entry',
        can_focus: true,
        hint_text: _('Search clipboard history...'),
        track_hover: true,
        x_expand: true,
        y_align: Clutter.ActorAlign.CENTER,
    });
    const searchText = searchInput.get_clutter_text();
    searchText.connect('text-changed', onTextChanged);
    searchText.connect('key-focus-in', () => searchShell.add_style_class_name('ch-search-focused'));
    searchText.connect('key-focus-out', () => searchShell.remove_style_class_name('ch-search-focused'));
    searchText.connect('key-press-event', (_actor, event) => {
        if (event.get_key_symbol() === Clutter.KEY_Escape && searchInput.get_text().length > 0) {
            searchInput.set_text('');
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    });
    searchShell.add_child(searchInput);

    const searchClearBtn = new St.Button({
        style_class: 'ch-search-inline-btn',
        can_focus: true,
        accessible_name: _('Clear search'),
        child: createSymbolicIcon('ch-close-symbolic', 'system-status-icon', 13),
        visible: false,
        y_align: Clutter.ActorAlign.CENTER,
    });
    searchClearBtn.connect('clicked', onClear);
    searchShell.add_child(searchClearBtn);

    const caseToggleBtn = new St.Button({
        style_class: 'ch-search-toggle-btn',
        can_focus: true,
        toggle_mode: true,
        accessible_name: _('Case-sensitive search'),
        child: new St.Label({ text: 'Aa', y_align: Clutter.ActorAlign.CENTER }),
        y_align: Clutter.ActorAlign.CENTER,
    });
    caseToggleBtn.connect('clicked', onToggleCase);
    searchShell.add_child(caseToggleBtn);

    const regexToggleBtn = new St.Button({
        style_class: 'ch-search-toggle-btn ch-search-regex-btn',
        can_focus: true,
        toggle_mode: true,
        accessible_name: _('Regular expression search'),
        child: new St.Label({ text: '.*', y_align: Clutter.ActorAlign.CENTER }),
        y_align: Clutter.ActorAlign.CENTER,
    });
    regexToggleBtn.connect('clicked', onToggleRegex);
    searchShell.add_child(regexToggleBtn);

    searchRow.add_child(searchShell);
    return { searchRow, searchShell, searchInput, searchClearBtn, caseToggleBtn, regexToggleBtn };
}

export function buildFilterRow(onSelectFilter) {
    const filterRow = new St.BoxLayout({
        style_class: 'ch-filter-row',
        x_expand: true,
    });
    const filterBox = new St.BoxLayout({
        style_class: 'ch-filter-bar',
        x_expand: true,
    });
    const filterChips = new Map();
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
        chip.connect('clicked', () => onSelectFilter(id));
        filterChips.set(id, chip);
        filterBox.add_child(chip);
    }
    filterRow.add_child(filterBox);
    return { filterRow, filterChips };
}

export function buildSectionHeader(text) {
    const header = new St.BoxLayout({
        style_class: 'ch-section-header',
        x_expand: true,
    });
    const label = new St.Label({
        text,
        style_class: 'ch-section-title',
    });
    header.add_child(label);
    return { header, label };
}

export function buildFilterEmptyState() {
    const filterEmptyRow = new St.BoxLayout({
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
    filterEmptyRow.add_child(filterEmptyBox);
    return filterEmptyRow;
}

export function buildEmptyState() {
    const emptyBox = new St.BoxLayout({
        style_class: 'ch-empty-state',
        y_expand: true,
        ...boxLayoutProps(true),
    });
    const emptyIcon = createSymbolicIcon('ch-clipboard-symbolic', 'system-status-icon ch-empty-icon', 48);
    emptyIcon.x_align = Clutter.ActorAlign.CENTER;
    emptyBox.add_child(emptyIcon);
    emptyBox.add_child(new St.Label({
        text: _('Clipboard is empty'),
        style_class: 'ch-empty-title',
        x_align: Clutter.ActorAlign.CENTER,
    }));
    emptyBox.add_child(new St.Label({
        text: _('Copied text and images will appear here'),
        style_class: 'ch-empty-subtitle',
        x_align: Clutter.ActorAlign.CENTER,
    }));
    return emptyBox;
}

export function buildFooterRow({
    privateMode,
    idleFooterText,
    onTogglePrivate,
    onResetTimer,
    onOpenPrefs,
    onRequestClear,
    onCancelClear,
    onConfirmClear,
    onHoverHint,
}) {
    const footerRow = new St.BoxLayout({
        style_class: 'ch-footer-row',
        x_expand: true,
    });
    const footerBar = new St.BoxLayout({
        style_class: 'ch-footer-bar',
        x_expand: true,
        y_align: Clutter.ActorAlign.CENTER,
    });

    const privateBtn = new St.Button({
        style_class: 'ch-private-pill',
        can_focus: true,
        toggle_mode: true,
        checked: privateMode,
        accessible_name: _('Private mode'),
        y_align: Clutter.ActorAlign.CENTER,
    });
    const privatePillBox = new St.BoxLayout({
        style_class: 'ch-private-pill-box',
        y_align: Clutter.ActorAlign.CENTER,
    });
    const privateIcon = createSymbolicIcon(
        privateMode ? 'ch-private-symbolic' : 'ch-shield-symbolic',
        'system-status-icon ch-footer-icon',
        14
    );
    privatePillBox.add_child(privateIcon);
    privatePillBox.add_child(new St.Label({
        text: _('Private'),
        style_class: 'ch-private-pill-label',
        y_align: Clutter.ActorAlign.CENTER,
    }));
    privateBtn.set_child(privatePillBox);
    privateBtn.connect('clicked', onTogglePrivate);
    footerBar.add_child(privateBtn);

    const hintLabel = new St.Label({
        text: idleFooterText,
        style_class: 'ch-footer-hint',
        x_expand: true,
        x_align: Clutter.ActorAlign.CENTER,
        y_align: Clutter.ActorAlign.CENTER,
    });
    footerBar.add_child(hintLabel);

    const countdownLabel = new St.Label({
        text: '',
        style_class: 'ch-countdown-pill',
        y_align: Clutter.ActorAlign.CENTER,
    });
    const resetTimerBtn = new St.Button({
        style_class: 'ch-footer-btn',
        can_focus: true,
        accessible_name: _('Reset timer'),
        child: createSymbolicIcon('ch-refresh-symbolic', 'system-status-icon', 14),
        y_align: Clutter.ActorAlign.CENTER,
    });
    resetTimerBtn.connect('clicked', onResetTimer);

    const prefsBtn = new St.Button({
        style_class: 'ch-footer-btn',
        can_focus: true,
        accessible_name: _('Settings'),
        child: createSymbolicIcon('ch-settings-symbolic', 'system-status-icon', 15),
        y_align: Clutter.ActorAlign.CENTER,
    });
    prefsBtn.connect('clicked', onOpenPrefs);

    const clearBtn = new St.Button({
        style_class: 'ch-footer-btn ch-footer-btn-danger',
        can_focus: true,
        accessible_name: _('Clear history'),
        child: createSymbolicIcon('ch-trash-symbolic', 'system-status-icon', 15),
        y_align: Clutter.ActorAlign.CENTER,
    });
    clearBtn.connect('clicked', onRequestClear);

    for (const btn of [resetTimerBtn, prefsBtn, clearBtn]) {
        btn.connect('notify::hover', () => onHoverHint(btn.hover ? btn.accessible_name : ''));
        btn.connect('key-focus-in', () => onHoverHint(btn.accessible_name));
        btn.connect('key-focus-out', () => onHoverHint(''));
    }

    footerBar.add_child(countdownLabel);
    footerBar.add_child(resetTimerBtn);
    footerBar.add_child(prefsBtn);
    footerBar.add_child(clearBtn);
    footerRow.add_child(footerBar);

    const confirmBar = new St.BoxLayout({
        style_class: 'ch-confirm-bar',
        x_expand: true,
        y_align: Clutter.ActorAlign.CENTER,
        visible: false,
    });
    const confirmLabel = new St.Label({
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
    cancelClearBtn.connect('clicked', onCancelClear);
    const doClearBtn = new St.Button({
        label: _('Clear'),
        style_class: 'ch-confirm-btn ch-confirm-btn-danger',
        can_focus: true,
        y_align: Clutter.ActorAlign.CENTER,
    });
    doClearBtn.connect('clicked', () => onConfirmClear(doClearBtn));
    confirmBar.add_child(confirmLabel);
    confirmBar.add_child(cancelClearBtn);
    confirmBar.add_child(doClearBtn);
    footerRow.add_child(confirmBar);

    return {
        footerRow,
        footerBar,
        privateBtn,
        privateIcon,
        hintLabel,
        countdownLabel,
        resetTimerBtn,
        prefsBtn,
        clearBtn,
        confirmBar,
        confirmLabel,
    };
}
