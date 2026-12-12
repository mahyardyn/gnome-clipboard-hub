import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';

import { HubPanelButton } from './src/ui/indicator.js';

export default class ClipboardHubExtension extends Extension {
    enable() {
        const versionLabel = this.metadata['version-name']
            ? `v${this.metadata['version-name']}`
            : '';
        this._button = new HubPanelButton({
            clipboard: St.Clipboard.get_default(),
            settings: this.getSettings(),
            openPreferences: () => this.openPreferences(),
            uuid: this.uuid,
            versionLabel,
        });

        Main.panel.addToStatusArea('clipboardHub', this._button, 1);
    }

    disable() {
        if (this._button) {
            this._button.destroy();
            this._button = null;
        }
    }
}
