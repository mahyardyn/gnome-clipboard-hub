import Clutter from 'gi://Clutter';
import St from 'gi://St';
import { gettext as _ } from 'resource:///org/gnome/shell/extensions/extension.js';

import { boxLayoutProps } from '../platform/shellCompat.js';

export function buildTagSheet({ initialTag, existingTags, onSave, onCancel }) {
    const sheet = new St.BoxLayout({
        ...boxLayoutProps(true),
        style_class: 'ch-tag-sheet',
        x_expand: true,
        y_expand: true,
    });

    sheet.add_child(new St.Label({
        text: _('Edit tag'),
        style_class: 'ch-tag-sheet-title',
    }));

    const entry = new St.Entry({
        text: initialTag ?? '',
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

    const commit = (value = entry.get_text()) => onSave((value ?? '').trim());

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
            chip.connect('clicked', () => commit(tag));
            chipsWrap.add_child(chip);
        }
    };
    renderChips();

    entry.clutter_text.connect('text-changed', renderChips);
    entry.clutter_text.connect('activate', () => commit());
    entry.clutter_text.connect('key-press-event', (_actor, event) => {
        const sym = event.get_key_symbol();
        if (sym === Clutter.KEY_Return || sym === Clutter.KEY_KP_Enter) {
            commit();
            return Clutter.EVENT_STOP;
        }
        if (sym === Clutter.KEY_Escape) {
            onCancel();
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    });

    const actions = new St.BoxLayout({
        style_class: 'ch-tag-sheet-actions',
        x_expand: true,
    });

    if (initialTag) {
        const removeBtn = new St.Button({
            label: _('Remove'),
            style_class: 'ch-confirm-btn ch-confirm-btn-danger',
            can_focus: true,
        });
        removeBtn.connect('clicked', () => commit(''));
        actions.add_child(removeBtn);
    }

    actions.add_child(new St.Widget({ x_expand: true }));

    const cancelBtn = new St.Button({
        label: _('Cancel'),
        style_class: 'ch-confirm-btn',
        can_focus: true,
    });
    cancelBtn.connect('clicked', onCancel);
    actions.add_child(cancelBtn);

    const saveBtn = new St.Button({
        label: _('Save'),
        style_class: 'ch-confirm-btn ch-tag-save-btn',
        can_focus: true,
    });
    saveBtn.connect('clicked', () => commit());
    actions.add_child(saveBtn);

    sheet.add_child(actions);

    return { sheet, entry };
}
