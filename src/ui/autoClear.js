import GLib from 'gi://GLib';

import { SchemaKey } from '../config/schemaKeys.js';

export class AutoClearController {
    #settings;
    #readPrefs;
    #onClear;
    #getControls;
    #intervalMinutesId = 0;
    #intervalEnabledId = 0;
    #cleanupTimerId = 0;
    #countdownTimerId = 0;

    constructor({ settings, readPrefs, onClear, getControls }) {
        this.#settings = settings;
        this.#readPrefs = readPrefs;
        this.#onClear = onClear;
        this.#getControls = getControls;
    }

    start() {
        const prefs = this.#readPrefs();
        this.#disconnectSettings();
        this.#clearTimers();

        this.#intervalMinutesId = this.#settings.connect(
            `changed::${SchemaKey.AUTO_CLEAR_MINUTES}`,
            (_s, key) => this.#onSettingChanged(key)
        );
        this.#intervalEnabledId = this.#settings.connect(
            `changed::${SchemaKey.AUTO_CLEAR_ENABLED}`,
            (_s, key) => this.#onSettingChanged(key)
        );

        if (!prefs.autoClearEnabled) {
            this.refreshCountdown();
            return;
        }

        const nowSec = Math.ceil(Date.now() / 1000);
        if (prefs.nextAutoClear === -1) {
            this.scheduleNext();
        } else if (prefs.nextAutoClear < nowSec) {
            this.#onClear();
            this.scheduleNext();
        } else {
            this.#armTimers((prefs.nextAutoClear - nowSec) * 1000);
        }
    }

    scheduleNext() {
        const prefs = this.#readPrefs();
        this.#clearTimers();

        if (!prefs.autoClearEnabled) {
            this.#stop();
            return;
        }

        const nowSec = Math.ceil(Date.now() / 1000);
        const targetSec = nowSec + prefs.autoClearMinutes * 60;
        this.#settings.set_int(SchemaKey.NEXT_AUTO_CLEAR_EPOCH, targetSec);
        this.refreshCountdown();
        this.#armTimers((targetSec - nowSec) * 1000);
    }

    refreshCountdown() {
        const prefs = this.#readPrefs();
        const { resetTimerBtn, countdownLabel } = this.#getControls();
        const active = prefs.autoClearEnabled;
        resetTimerBtn.visible = active;
        countdownLabel.visible = active;
        if (!active)
            return;

        const remaining = prefs.nextAutoClear - Math.ceil(Date.now() / 1000);
        if (remaining <= 0) {
            countdownLabel.set_text('');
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
        countdownLabel.set_text(parts.join(' '));
    }

    destroy() {
        this.#clearTimers();
        this.#disconnectSettings();
        this.#settings = null;
        this.#readPrefs = null;
        this.#onClear = null;
        this.#getControls = null;
    }

    #onSettingChanged(key) {
        const prefs = this.#readPrefs();
        if (key === SchemaKey.AUTO_CLEAR_MINUTES) {
            this.scheduleNext();
        } else if (key === SchemaKey.AUTO_CLEAR_ENABLED) {
            this.#stop();
            if (prefs.autoClearEnabled)
                this.start();
        }
    }

    #stop() {
        this.#clearTimers();
        this.refreshCountdown();
        this.#settings.set_int(SchemaKey.NEXT_AUTO_CLEAR_EPOCH, -1);
    }

    #armTimers(delayMs) {
        this.#clearTimers();
        this.#cleanupTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delayMs, () => {
            this.#cleanupTimerId = 0;
            this.#onClear();
            this.scheduleNext();
            return GLib.SOURCE_REMOVE;
        });
        this.#countdownTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => {
            this.refreshCountdown();
            return GLib.SOURCE_CONTINUE;
        });
    }

    #clearTimers() {
        if (this.#cleanupTimerId) {
            GLib.Source.remove(this.#cleanupTimerId);
            this.#cleanupTimerId = 0;
        }
        if (this.#countdownTimerId) {
            GLib.Source.remove(this.#countdownTimerId);
            this.#countdownTimerId = 0;
        }
    }

    #disconnectSettings() {
        if (this.#intervalMinutesId) {
            this.#settings.disconnect(this.#intervalMinutesId);
            this.#intervalMinutesId = 0;
        }
        if (this.#intervalEnabledId) {
            this.#settings.disconnect(this.#intervalEnabledId);
            this.#intervalEnabledId = 0;
        }
    }
}
