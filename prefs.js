import { ExtensionPreferences } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import { PreferencesBuilder } from './src/prefs/pages.js';

export default class ClipboardHubPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        window._settings = settings;
        window.set_default_size(680, 640);
        window.set_search_enabled(true);

        const builder = new PreferencesBuilder(settings, this.uuid, window, this.metadata);
        for (const page of builder.buildPages())
            window.add(page);

        window.connect('close-request', () => {
            builder.destroy();
            window._settings = null;
        });
    }
}
