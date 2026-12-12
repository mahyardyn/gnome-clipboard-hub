import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import St from 'gi://St';
import * as AnimationUtils from 'resource:///org/gnome/shell/misc/animationUtils.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import { gettext as _ } from 'resource:///org/gnome/shell/extensions/extension.js';

import { boxLayoutProps, setStageCursor } from '../platform/shellCompat.js';
import { createSymbolicIcon, getSymbolicGicon } from './icons.js';

function createIconAction(iconName, accessibleName, visible, extraClass = '') {
    return new St.Button({
        style_class: extraClass ? `ch-action-btn ${extraClass}` : 'ch-action-btn',
        can_focus: true,
        accessible_name: accessibleName,
        child: createSymbolicIcon(iconName, 'system-status-icon', 14),
        visible,
        x_expand: false,
        y_align: Clutter.ActorAlign.CENTER,
    });
}

export function extractHexColor(text) {
    if (!text)
        return null;
    const trimmed = text.trim();
    return /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(trimmed)
        ? trimmed
        : null;
}

export function formatImageMime(mime) {
    if (!mime)
        return 'IMAGE';
    const sub = mime.split('/')[1] || 'image';
    return sub.split('+')[0].toUpperCase();
}

export function formatByteSize(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0)
        return '';
    if (bytes < 1024)
        return `${bytes} B`;
    if (bytes < 1024 * 1024)
        return `${Math.round(bytes / 1024)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatRelativeTime(timestamp) {
    if (!Number.isFinite(timestamp) || timestamp <= 0)
        return '';
    const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
    if (diffSec < 60)
        return _('Just now');
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60)
        return _('%dm ago').replace('%d', String(diffMin));
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24)
        return _('%dh ago').replace('%d', String(diffHr));
    const diffDay = Math.floor(diffHr / 24);
    if (diffDay === 1)
        return _('Yesterday');
    return _('%dd ago').replace('%d', String(diffDay));
}

export function applyBidiAndEllipsize(label, rawText) {
    label.clutter_text.set_ellipsize(Pango.EllipsizeMode.END);
    if (rawText) {
        const dir = Pango.find_base_dir(rawText, -1);
        if (dir === Pango.Direction.RTL)
            label.set_text_direction(Clutter.TextDirection.RTL);
        else if (dir === Pango.Direction.LTR)
            label.set_text_direction(Clutter.TextDirection.LTR);
    }
}

export function detectContentBadge(text) {
    if (!text)
        return null;
    const trimmed = text.trim();
    if (/^https?:\/\/\S+$/i.test(trimmed))
        return 'ch-link-symbolic';
    if (/^(?:sudo\s+|git\s+|npm\s+|node\s+|docker\s+|\.\/|<[a-z!]|import\s+|export\s+|const\s+|let\s+|function\s+|\{[\s\S]*\})/i.test(trimmed))
        return 'ch-code-symbolic';
    return null;
}

export function syncRowColorSwatch(row) {
    if (row.colorSwatch) {
        row.baseBox.remove_child(row.colorSwatch);
        row.colorSwatch.destroy();
        row.colorSwatch = null;
    }
    if (row.contentBadge) {
        row.baseBox.remove_child(row.contentBadge);
        row.contentBadge.destroy();
        row.contentBadge = null;
    }

    if (!row.item.isText)
        return;

    row.label.remove_style_class_name('ch-code-text');
    const raw = row.item.text();
    const hex = extractHexColor(raw);
    if (hex) {
        row.colorSwatch = new St.Widget({
            style_class: 'ch-color-swatch',
            style: `background-color: ${hex};`,
            y_align: Clutter.ActorAlign.CENTER,
        });
        row.baseBox.insert_child_below(row.colorSwatch, row.label);
        return;
    }

    const badgeIcon = detectContentBadge(raw);
    if (badgeIcon) {
        if (badgeIcon === 'ch-code-symbolic')
            row.label.add_style_class_name('ch-code-text');
        row.contentBadge = createSymbolicIcon(badgeIcon, 'system-status-icon ch-content-badge', 12);
        row.contentBadge.y_align = Clutter.ActorAlign.CENTER;
        row.baseBox.insert_child_below(row.contentBadge, row.tagPill ?? row.pinBadge);
    }
}

export function syncRowTagPill(row) {
    if (row.tagPill) {
        row.baseBox.remove_child(row.tagPill);
        row.tagPill.destroy();
        row.tagPill = null;
    }

    const tag = row.item.tag;
    if (tag) {
        row.tagPill = new St.Label({
            text: tag,
            style_class: 'ch-tag-pill',
            y_align: Clutter.ActorAlign.CENTER,
            visible: !row.actionsOverlay.visible,
        });
        row.baseBox.insert_child_below(row.tagPill, row.pinBadge);
    }
}

function isPointerInDragHandleZone(row) {
    if (!row.dragHandle || !row.dragHandle.visible)
        return false;
    if (row.dragHandle.hover)
        return true;
    const [px] = global.get_pointer();
    const [hx] = row.dragHandle.get_transformed_position();
    const [hw] = row.dragHandle.get_transformed_size();
    if (hw <= 0)
        return false;
    return px <= hx + hw + 8;
}

export function syncRowActionsVisibility(row, prefs) {
    const mode = prefs.rowActionsVisibility;
    const hasAnyVisible = Boolean(
        prefs.showPaste ||
        (prefs.showDelete && prefs.allowDelete) ||
        prefs.showTag ||
        prefs.showPin ||
        (row.editBtn && prefs.showEdit) ||
        (row.previewBtn && prefs.showPreview)
    );

    row.pasteBtn.visible = prefs.showPaste;
    row.deleteBtn.visible = prefs.showDelete && prefs.allowDelete;
    row.tagBtn.visible = prefs.showTag;
    row.pinBtn.visible = prefs.showPin;
    if (row.editBtn)
        row.editBtn.visible = prefs.showEdit;
    if (row.previewBtn)
        row.previewBtn.visible = prefs.showPreview;
    if (row.dragHandle)
        row.dragHandle.visible = Boolean(row.item.pinned) && !row._isFiltered && prefs.enablePinnedDragDrop;

    if (!hasAnyVisible || mode === 'hidden') {
        row.actionsBox.visible = false;
        row.actionsOverlay.visible = false;
        row.actionsOverlay.reactive = false;
        row.pinBadge.visible = Boolean(row.item.pinned);
        if (row.tagPill)
            row.tagPill.visible = true;
        row.label.set_style(null);
        if (row.imageInfoBox)
            row.imageInfoBox.set_style(null);
        row.actor.remove_style_class_name('ch-row-actions-visible');
        return;
    }

    if (mode === 'always') {
        const parent = row.actionsBox.get_parent();
        if (parent !== row.baseBox) {
            if (parent)
                parent.remove_child(row.actionsBox);
            row.baseBox.add_child(row.actionsBox);
        }
        row.actionsBox.visible = true;
        row.actionsBox.reactive = true;
        row.actionsOverlay.visible = false;
        row.actionsOverlay.reactive = false;
        row.pinBadge.visible = Boolean(row.item.pinned) && !prefs.showPin;
        if (row.tagPill)
            row.tagPill.visible = true;
        row.label.set_style(null);
        if (row.imageInfoBox)
            row.imageInfoBox.set_style(null);
        row.actor.add_style_class_name('ch-row-actions-visible');
        return;
    }

    const parent = row.actionsBox.get_parent();
    if (parent !== row.actionsOverlay) {
        if (parent)
            parent.remove_child(row.actionsBox);
        row.actionsOverlay.add_child(row.actionsBox);
    }

    const draggingOrHandleHover = Boolean(row._isDragging || isPointerInDragHandleZone(row));
    const revealed = !draggingOrHandleHover && Boolean(row.hover || row._keyboardFocused || row._actionsHasFocus);
    row.actionsBox.visible = true;
    row.actionsOverlay.visible = revealed;
    row.actionsOverlay.reactive = revealed;
    const showPinIndicator = Boolean(row.item.pinned) && !row._hidePinBadge && (!row._inPinnedSection || row._isFiltered);
    row.pinBadge.visible = showPinIndicator && !(revealed && prefs.showPin);
    if (row.tagPill)
        row.tagPill.visible = !revealed;
    if (revealed) {
        const [, natWidth] = row.actionsBox.get_preferred_width(-1);
        const actionsWidth = Math.max(row.actionsBox.width || 0, natWidth || 0);
        const pad = Math.max(0, Math.ceil(actionsWidth) + 8);
        const padStyle = pad > 8 ? `padding-right: ${pad}px;` : null;
        row.label.set_style(padStyle);
        if (row.imageInfoBox)
            row.imageInfoBox.set_style(padStyle);
        row.actor.add_style_class_name('ch-row-actions-visible');
    } else {
        row.label.set_style(null);
        if (row.imageInfoBox)
            row.imageInfoBox.set_style(null);
        row.actor.remove_style_class_name('ch-row-actions-visible');
    }
}

export function createEntryRow({ item, prefs, menu, getScrollView, handlers }) {
    const row = new PopupMenu.PopupMenuItem('');
    row.setOrnament(PopupMenu.Ornament.HIDDEN);
    row.actor.add_style_class_name('ch-entry-row');
    row.actor.set_height(40);
    row.menu = menu;
    row.item = item;
    row._prefs = prefs;
    row._actionsHasFocus = false;
    row._keyboardFocused = false;
    row._inPinnedSection = Boolean(item.pinned);
    row._isFiltered = false;
    row.rawText = item.text();
    row.selected = false;

    row.rowStack = new St.Widget({
        layout_manager: new Clutter.BinLayout(),
        x_expand: true,
        y_expand: false,
        height: 40,
    });
    row.baseBox = new St.BoxLayout({
        style_class: 'ch-row-base',
        x_expand: true,
        y_expand: false,
        height: 40,
        x_align: Clutter.ActorAlign.FILL,
        y_align: Clutter.ActorAlign.CENTER,
    });

    row.actor.remove_child(row.label);
    row.actor.add_child(row.rowStack);
    row.rowStack.add_child(row.baseBox);

    if (item.pinned) {
        row.dragHandle = new St.Button({
            style_class: 'ch-drag-handle',
            reactive: true,
            track_hover: true,
            can_focus: false,
            x_expand: false,
            y_align: Clutter.ActorAlign.CENTER,
            accessible_name: _('Drag to reorder pinned item'),
            child: new St.Icon({
                icon_name: 'list-drag-handle-symbolic',
                style_class: 'system-status-icon ch-drag-icon',
                icon_size: 14,
            }),
        });
        row.dragHandle.connect('notify::hover', () => {
            if (row._isFiltered || !row._prefs.enablePinnedDragDrop)
                return;
            setStageCursor(
                row.dragHandle.hover ? Meta.Cursor.POINTING_HAND : Meta.Cursor.DEFAULT
            );
            syncRowActionsVisibility(row, row._prefs);
        });
        row.baseBox.add_child(row.dragHandle);
    }

    if (item.isImage) {
        row.thumbFrame = new St.Bin({
            style_class: 'ch-menu-thumb-frame',
            width: 44,
            height: 28,
            y_align: Clutter.ActorAlign.CENTER,
        });
        row.baseBox.add_child(row.thumbFrame);
    }

    row.label.x_expand = true;
    row.label.y_align = Clutter.ActorAlign.CENTER;
    applyBidiAndEllipsize(row.label, row.rawText);
    row.baseBox.add_child(row.label);

    if (item.isImage) {
        row.label.visible = false;
        row.imageInfoBox = new St.BoxLayout({
            ...boxLayoutProps(true),
            style_class: 'ch-image-info',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        row.imageTitle = new St.Label({
            text: _('Image'),
            style_class: 'ch-image-title',
        });
        row.imageTitle.clutter_text.set_ellipsize(Pango.EllipsizeMode.END);
        row.imageMeta = new St.Label({
            text: formatImageMime(item.mime),
            style_class: 'ch-image-meta',
        });
        row.imageMeta.clutter_text.set_ellipsize(Pango.EllipsizeMode.END);
        row.imageInfoBox.add_child(row.imageTitle);
        row.imageInfoBox.add_child(row.imageMeta);
        row.baseBox.add_child(row.imageInfoBox);
    }

    row.pinBadge = new St.Icon({
        gicon: getSymbolicGicon('ch-pin-symbolic'),
        style_class: 'system-status-icon ch-pin-badge',
        icon_size: 12,
        y_align: Clutter.ActorAlign.CENTER,
        visible: false,
    });
    row.baseBox.add_child(row.pinBadge);

    row.actionsOverlay = new St.BoxLayout({
        style_class: 'ch-row-actions-overlay',
        x_expand: true,
        height: 36,
        x_align: Clutter.ActorAlign.END,
        y_align: Clutter.ActorAlign.CENTER,
        visible: false,
        reactive: false,
    });
    row.rowStack.add_child(row.actionsOverlay);

    row.actionsBox = new St.BoxLayout({
        style_class: 'ch-row-actions',
        height: 24,
        y_align: Clutter.ActorAlign.CENTER,
    });
    row.actionsOverlay.add_child(row.actionsBox);

    if (item.isText)
        syncRowColorSwatch(row);

    if (item.tag)
        syncRowTagPill(row);

    const actionButtons = [];

    if (item.isImage) {
        row.previewBtn = createIconAction('ch-preview-symbolic', _('Preview image (H)'), prefs.showPreview);
        row.previewBtn.connect('clicked', () => handlers.onPreview(row, false));
        row.actionsBox.add_child(row.previewBtn);
        actionButtons.push(row.previewBtn);
    }

    if (item.isText) {
        row.editBtn = createIconAction('ch-edit-symbolic', _('Edit text (E)'), prefs.showEdit);
        row.editBtn.connect('clicked', () => handlers.onEdit(row, false));
        row.actionsBox.add_child(row.editBtn);
        actionButtons.push(row.editBtn);
    }

    const pinClass = item.pinned ? 'ch-pin-btn ch-pin-active' : 'ch-pin-btn';
    row.pinBtn = createIconAction('ch-pin-symbolic', item.pinned ? _('Unpin (P)') : _('Pin (P)'), prefs.showPin, pinClass);
    row.pinBtn.connect('clicked', () => handlers.onPin(row, false));
    row.actionsBox.add_child(row.pinBtn);
    actionButtons.push(row.pinBtn);

    row.pasteBtn = createIconAction('ch-paste-symbolic', _('Quick paste (V)'), prefs.showPaste);
    row.pasteBtn.connect('clicked', () => handlers.onPaste(row));
    row.actionsBox.add_child(row.pasteBtn);
    actionButtons.push(row.pasteBtn);

    row.tagBtn = createIconAction('ch-tag-symbolic', _('Edit tag (T)'), prefs.showTag);
    row.tagBtn.connect('clicked', () => handlers.onTag(row, false));
    row.actionsBox.add_child(row.tagBtn);
    actionButtons.push(row.tagBtn);

    row.deleteBtn = createIconAction(
        'ch-trash-symbolic',
        _('Delete (Del)'),
        prefs.showDelete && prefs.allowDelete,
        'ch-action-btn-danger'
    );
    row.deleteBtn.connect('clicked', () => handlers.onDelete(row, false));
    row.actionsBox.add_child(row.deleteBtn);
    actionButtons.push(row.deleteBtn);

    row.connect('activate', () => handlers.onActivate(row));
    row.connect('key-focus-in', () => {
        if (!row.hover) {
            row._keyboardFocused = true;
            const scrollView = getScrollView(row);
            if (scrollView)
                AnimationUtils.ensureActorVisibleInScrollView(scrollView, row);
        }
        syncRowActionsVisibility(row, row._prefs);
    });
    row.connect('key-focus-out', () => {
        row._keyboardFocused = false;
        syncRowActionsVisibility(row, row._prefs);
    });

    row.actor.connect('key-press-event', (_actor, event) => {
        switch (event.get_key_symbol()) {
            case Clutter.KEY_space:
                if (item.isImage)
                    handlers.onPreview(row, true);
                else
                    handlers.onQuickLook(row, true);
                return Clutter.EVENT_STOP;
            case Clutter.KEY_Delete:
                handlers.onDelete(row, true);
                return Clutter.EVENT_STOP;
            case Clutter.KEY_p:
                handlers.onPin(row, true);
                return Clutter.EVENT_STOP;
            case Clutter.KEY_v:
                handlers.onPaste(row);
                return Clutter.EVENT_STOP;
            case Clutter.KEY_h:
                if (item.isImage) {
                    handlers.onPreview(row, true);
                    return Clutter.EVENT_STOP;
                }
                break;
            case Clutter.KEY_e:
                if (item.isText) {
                    handlers.onEdit(row, true);
                    return Clutter.EVENT_STOP;
                }
                break;
            case Clutter.KEY_t:
                handlers.onTag(row, true);
                return Clutter.EVENT_STOP;
            case Clutter.KEY_KP_Enter:
            case Clutter.KEY_Return:
                handlers.onActivate(row);
                return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    });

    let focusIdleId = 0;
    for (const btn of actionButtons) {
        btn.connect('notify::hover', () => {
            handlers.onHoverHint(btn.hover ? btn.accessible_name : '');
        });
        btn.connect('key-focus-in', () => {
            row._actionsHasFocus = true;
            handlers.onHoverHint(btn.accessible_name);
            syncRowActionsVisibility(row, row._prefs);
        });
        btn.connect('key-focus-out', () => {
            handlers.onHoverHint('');
            if (focusIdleId)
                GLib.Source.remove(focusIdleId);
            focusIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                focusIdleId = 0;
                const focus = global.stage.key_focus;
                row._actionsHasFocus = Boolean(focus && row.actionsBox.contains(focus));
                syncRowActionsVisibility(row, row._prefs);
                return GLib.SOURCE_REMOVE;
            });
        });
    }

    row.connect('destroy', () => {
        if (row.dragHandle && row.dragHandle.hover)
            setStageCursor(Meta.Cursor.DEFAULT);
        if (focusIdleId) {
            GLib.Source.remove(focusIdleId);
            focusIdleId = 0;
        }
    });

    let lastInHandleZone = false;
    if (item.pinned) {
        row.actor.connect('motion-event', () => {
            if (!row.hover || row._isDragging)
                return Clutter.EVENT_PROPAGATE;
            const inZone = isPointerInDragHandleZone(row);
            if (inZone !== lastInHandleZone) {
                lastInHandleZone = inZone;
                syncRowActionsVisibility(row, row._prefs);
            }
            return Clutter.EVENT_PROPAGATE;
        });
    }
    row.connect('notify::hover', () => {
        if (!row.hover) {
            lastInHandleZone = false;
            row._keyboardFocused = false;
            if (row.active)
                row.active = false;
        } else {
            lastInHandleZone = isPointerInDragHandleZone(row);
        }
        syncRowActionsVisibility(row, row._prefs);
    });
    row.actor.connect('leave-event', () => {
        row._keyboardFocused = false;
        if (row.active)
            row.active = false;
        if (!row._actionsHasFocus)
            syncRowActionsVisibility(row, row._prefs);
    });
    syncRowActionsVisibility(row, prefs);

    return row;
}
