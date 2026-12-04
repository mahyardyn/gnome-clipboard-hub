import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

export class PasteSynthesizer {
    #virtualKeyboard;
    #inputPurpose;

    constructor() {
        this.#virtualKeyboard = this.#createVirtualKeyboard();

        Main.inputMethod.connectObject(
            'notify::content-purpose',
            method => {
                this.#inputPurpose = method.content_purpose;
            },
            this
        );
    }

    #createVirtualKeyboard() {
        const seatProviders = [
            () => global.stage?.context?.get_backend?.()?.get_default_seat?.(),
            () => global.stage?.get_context?.()?.get_backend?.()?.get_default_seat?.(),
            () => Clutter.get_default_backend?.()?.get_default_seat?.(),
            () => global.backend?.get_default_seat?.(),
        ];
        for (const getSeat of seatProviders) {
            try {
                const dev = getSeat()?.create_virtual_device?.(Clutter.InputDeviceType.KEYBOARD_DEVICE);
                if (dev)
                    return dev;
            } catch {
                // Try next seat provider on this GNOME Shell version.
            }
        }
        return null;
    }

    destroy() {
        Main.inputMethod.disconnectObject(this);
        this.#virtualKeyboard?.run_dispose?.();
        this.#virtualKeyboard = null;
    }

    triggerPaste() {
        const isTerminal = this.#inputPurpose === Clutter.InputContentPurpose.TERMINAL;
        if (isTerminal)
            this.#tap(Clutter.KEY_Control_L, Clutter.KEY_Shift_L, Clutter.KEY_Insert);
        else
            this.#tap(Clutter.KEY_Shift_L, Clutter.KEY_Insert);
    }

    #tap(...keys) {
        if (!this.#virtualKeyboard)
            return;

        const baseTime = GLib.get_monotonic_time();
        let step = 0;
        for (const key of keys)
            this.#emit(key, Clutter.KeyState.PRESSED, baseTime + step++);
        for (let i = keys.length - 1; i >= 0; i--)
            this.#emit(keys[i], Clutter.KeyState.RELEASED, baseTime + step++);
    }

    #emit(key, state, timeUs) {
        this.#virtualKeyboard.notify_keyval(timeUs, key, state);
    }
}
