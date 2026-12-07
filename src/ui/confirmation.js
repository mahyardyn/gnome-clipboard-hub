import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import St from 'gi://St';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';

import { boxLayoutProps } from '../platform/shellCompat.js';

export class ConfirmationController {
    #activeDialog = null;

    prompt({ title, message, detail = '', confirmLabel, cancelLabel, onConfirm }) {
        if (this.#activeDialog)
            return;

        const body = detail ? `${message}\n${detail}` : message;
        this.#activeDialog = new PromptDialog(title, body, confirmLabel, cancelLabel, onConfirm);
        this.#activeDialog.onClose = () => {
            this.#activeDialog = null;
        };
        this.#activeDialog.open();
    }

    destroy() {
        this.#activeDialog?.destroy();
        this.#activeDialog = null;
    }
}

const PromptDialog = GObject.registerClass(
    class PromptDialog extends ModalDialog.ModalDialog {
        constructor(title, body, confirmLabel, cancelLabel, onConfirm) {
            super();

            const wrapper = new St.BoxLayout();
            this.contentLayout.add_child(wrapper);

            const content = new St.BoxLayout({
                ...boxLayoutProps(true),
            });
            wrapper.add_child(content);

            content.add_child(new St.Label({
                style_class: 'ch-dialog-title',
                x_align: Clutter.ActorAlign.CENTER,
                text: title,
            }));

            content.add_child(new St.Label({
                style_class: 'ch-dialog-body',
                x_align: Clutter.ActorAlign.CENTER,
                text: body,
            }));

            this.setButtons([
                {
                    label: cancelLabel,
                    action: () => {
                        this.close();
                        this.onClose?.();
                    },
                    key: Clutter.KEY_Escape,
                },
                {
                    label: confirmLabel,
                    action: () => {
                        this.close();
                        this.onClose?.();
                        onConfirm();
                    },
                },
            ]);
        }
    }
);
