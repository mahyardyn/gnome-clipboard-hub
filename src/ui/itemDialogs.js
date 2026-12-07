import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';
import { gettext as _ } from 'resource:///org/gnome/shell/extensions/extension.js';

import { boxLayoutProps } from '../platform/shellCompat.js';

export function openTagPrompt({ currentTag, onSave, onDone }) {
    const dialog = new ModalDialog.ModalDialog({ destroyOnClose: true });

    const box = new St.BoxLayout({
        ...boxLayoutProps(true),
        style_class: 'ch-dialog-content',
    });
    box.add_child(new St.Label({
        text: _('Entry Tag'),
        style_class: 'ch-dialog-title',
    }));

    const input = new St.Entry({
        text: currentTag || '',
        hint_text: _('Enter tag...'),
        can_focus: true,
        x_expand: true,
        style: 'min-width: 320px;',
    });
    box.add_child(input);
    dialog.contentLayout.add_child(box);

    dialog.addButton({
        label: _('Discard'),
        action: () => {
            dialog.close();
            onDone?.();
        },
        key: Clutter.KEY_Escape,
    });

    dialog.addButton({
        label: _('Save'),
        action: () => {
            onSave(input.get_text().trim() || null);
            dialog.close();
            onDone?.();
        },
        default: true,
    });

    dialog.open();
    input.grab_key_focus();
}

export function openEditPrompt({ initialText, onSave, onDone }) {
    const dialog = new ModalDialog.ModalDialog({ destroyOnClose: true });

    const box = new St.BoxLayout({
        ...boxLayoutProps(true),
        style_class: 'ch-dialog-content',
    });
    box.add_child(new St.Label({
        text: _('Edit Clipboard Entry'),
        style_class: 'ch-dialog-title',
    }));

    const scroller = new St.ScrollView({
        hscrollbar_policy: St.PolicyType.NEVER,
        vscrollbar_policy: St.PolicyType.AUTOMATIC,
        x_expand: true,
        y_expand: false,
        style: 'min-width: 420px; min-height: 120px; max-height: 400px;',
    });

    const editor = new Clutter.Text({
        text: initialText,
        editable: true,
        reactive: true,
        single_line_mode: false,
        activatable: false,
        line_wrap: true,
    });

    const selectionBg = new Cogl.Color();
    selectionBg.init_from_4f(0.39, 0.59, 1.0, 0.71);
    const selectionFg = new Cogl.Color();
    selectionFg.init_from_4f(1.0, 1.0, 1.0, 1.0);
    editor.selection_color = selectionBg;
    editor.selected_text_color = selectionFg;

    const surface = new St.BoxLayout({
        style_class: 'ch-edit-surface',
        x_expand: true,
        y_expand: true,
        ...boxLayoutProps(true),
    });
    surface.connect('style-changed', () => {
        editor.color = surface.get_theme_node().get_foreground_color();
    });
    surface.add_child(editor);
    scroller.add_child(surface);
    box.add_child(scroller);
    dialog.contentLayout.add_child(box);

    dialog.addButton({
        label: _('Discard'),
        action: () => {
            dialog.close();
            onDone?.();
        },
        key: Clutter.KEY_Escape,
    });

    dialog.addButton({
        label: _('Save'),
        action: () => {
            onSave(editor.get_text());
            dialog.close();
            onDone?.();
        },
        default: true,
    });

    dialog.open();
    editor.grab_key_focus();
}

export function openQuickLook({ text, onDone }) {
    const dialog = new ModalDialog.ModalDialog({ destroyOnClose: true });

    const box = new St.BoxLayout({
        ...boxLayoutProps(true),
        style_class: 'ch-dialog-content',
    });
    box.add_child(new St.Label({
        text: _('Quick Look'),
        style_class: 'ch-dialog-title',
    }));

    const scroller = new St.ScrollView({
        hscrollbar_policy: St.PolicyType.NEVER,
        vscrollbar_policy: St.PolicyType.AUTOMATIC,
        x_expand: true,
        y_expand: false,
        style: 'min-width: 440px; min-height: 120px; max-height: 420px;',
    });

    const surface = new St.BoxLayout({
        style_class: 'ch-edit-surface',
        x_expand: true,
        y_expand: true,
        ...boxLayoutProps(true),
    });
    const label = new St.Label({
        text,
        x_expand: true,
    });
    label.clutter_text.line_wrap = true;
    label.clutter_text.selectable = true;
    surface.add_child(label);
    scroller.add_child(surface);
    box.add_child(scroller);
    dialog.contentLayout.add_child(box);

    dialog.addButton({
        label: _('Close'),
        action: () => {
            dialog.close();
            onDone?.();
        },
        key: Clutter.KEY_Escape,
        default: true,
    });

    dialog.open();
}

export class ImageLightbox {
    #overlay = null;

    open(store, item, onClose = null) {
        this.close();

        const monitor = Main.layoutManager.currentMonitor;
        const overlay = new St.Widget({
            reactive: true,
            can_focus: true,
            x: monitor.x,
            y: monitor.y,
            width: monitor.width,
            height: monitor.height,
            style_class: 'ch-lightbox-backdrop',
        });

        this.#overlay = overlay;
        global.stage.add_child(overlay);
        overlay.grab_key_focus();

        const dismiss = () => {
            this.close();
            onClose?.();
        };

        overlay._clickId = overlay.connect('button-press-event', () => {
            dismiss();
            return Clutter.EVENT_STOP;
        });
        overlay._keyId = overlay.connect('key-press-event', (_actor, event) => {
            if (event.get_key_symbol() === Clutter.KEY_Escape) {
                dismiss();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });

        const maxW = Math.floor(monitor.width * 0.5);
        const maxH = Math.floor(monitor.height * 0.4);
        const frame = new St.Bin({
            style_class: 'ch-lightbox-frame',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        frame.add_constraint(new Clutter.AlignConstraint({
            source: overlay,
            align_axis: Clutter.AlignAxis.X_AXIS,
            factor: 0.5,
        }));
        frame.add_constraint(new Clutter.AlignConstraint({
            source: overlay,
            align_axis: Clutter.AlignAxis.Y_AXIS,
            factor: 0.5,
        }));
        overlay.add_child(frame);

        store.loadPreviewTexture(item).then(actor => {
            if (this.#overlay !== overlay || !actor)
                return;

            let contentId = actor.connect('notify::content', () => {
                const [, natW] = actor.get_preferred_width(-1);
                const [, natH] = actor.get_preferred_height(-1);
                if (natW > 0 && natH > 0) {
                    actor.disconnect(contentId);
                    contentId = 0;
                    const scale = Math.min(1, maxW / natW, maxH / natH);
                    frame.set_size(Math.round(natW * scale), Math.round(natH * scale));
                }
            });

            actor.connect('destroy', () => {
                if (contentId) {
                    actor.disconnect(contentId);
                    contentId = 0;
                }
            });

            frame.set_child(actor);
        }).catch(err => console.error('Clipboard Hub: failed to load image preview', err));
    }

    close() {
        if (!this.#overlay)
            return;

        const overlay = this.#overlay;
        this.#overlay = null;

        if (overlay._clickId)
            overlay.disconnect(overlay._clickId);
        if (overlay._keyId)
            overlay.disconnect(overlay._keyId);
        if (overlay.get_parent())
            global.stage.remove_child(overlay);
        overlay.destroy();
    }
}
