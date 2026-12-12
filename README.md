<div align="center">

# Clipboard Hub

**A local-first clipboard history manager for GNOME Shell 45–51 with live search, pinning, tagging, inline editing, image caching, and GTK4 preferences.**

[![GNOME Shell 45-51](https://badgen.net/badge/GNOME%20Shell/45%E2%80%9351/blue)](metadata.json)
[![Version 1.1.0](https://badgen.net/badge/Version/1.1.0/purple)](metadata.json)
[![Runtime GJS ESM](https://badgen.net/badge/Runtime/GJS%20ESM/orange)](extension.js)
[![Display X11 & Wayland](https://badgen.net/badge/Display/X11%20%7C%20Wayland/grey)](README.md)
[![License: MIT](https://badgen.net/badge/License/MIT/green)](LICENSE)

<img width="100%" alt="Gnome Clipboard Hub" src="https://github.com/user-attachments/assets/9952a60d-3f02-4864-bf5c-7f1da818c8ca" />

</div>

---

## Features

- **Text & Image History:** Captures text and image copies from `St.Clipboard`, persists them locally in `~/.cache/clipboard-hub@mahyardyn/`, and enforces configurable history and cache size limits.
- **Search, Pin, Tag & Edit:** Filter history live (plain text, case-sensitive, or regex), pin favorites, attach custom tags, edit text entries inline, and preview cached images in a centered overlay.
- **Quick Paste & Keyboard Control:** Paste directly into the active window (using `Ctrl+Shift+Insert` in terminals) or cycle through entries with global shortcuts.
- **Privacy Controls:** Pause tracking with Private Mode, ignore specific `WM_CLASS` windows, keep unpinned items in memory only, clear on boot, or schedule automatic interval cleanup.
- **GTK4 / Libadwaita Preferences:** Configure all 45 settings, custom shortcuts, excluded apps, and `.tar.gz` history export/import from a dedicated preferences window.

## Supported Systems

Works on any Linux distribution running **GNOME Shell 45–51** (Wayland on 45–51, X11 on 45–49):

| Distribution | GNOME Shell |
| :--- | :--- |
| **Zorin OS 18** | `46` |
| **Ubuntu** `24.04 LTS` / `24.10` / `25.04` / `25.10` / `26.04 LTS` / `26.10` | `46`–`51` |
| **Fedora Workstation** `39`–`45` | `45`–`51` |
| **Debian 13 (Trixie)** | `48` |
| **Arch Linux** | `45`–`51` |

## Install

### Option 1: From GNOME Extensions (Recommended)

[<img width="200" alt="Get it on GNOME Extensions" src="https://github.com/andyholmes/gnome-shell-extensions-badge/raw/master/get-it-on-ego.png">](https://extensions.gnome.org/extension/12241/clipboard-hub/)

### Option 2: From Release Bundle

1. Download [`clipboard-hub@mahyardyn.shell-extension.zip`](https://github.com/mahyardyn/gnome-clipboard-hub/releases/latest/download/clipboard-hub@mahyardyn.shell-extension.zip) from the latest GitHub Release.

2. Open Terminal in the folder where you saved the file (for example `~/Downloads`) and run:

   ```bash
   gnome-extensions install -f clipboard-hub@mahyardyn.shell-extension.zip
   ```

3. **Reload GNOME Shell** so it detects the new extension:
   - **Wayland:** Log out and log back in.
   - **X11:** Press `Alt + F2`, type `r`, and press `Enter`.

4. Enable the extension from Terminal (or toggle **Clipboard Hub** on in **Extension Manager**):

   ```bash
   gnome-extensions enable clipboard-hub@mahyardyn
   ```

5. Open preferences anytime with:

   ```bash
   gnome-extensions prefs clipboard-hub@mahyardyn
   ```

### Option 3: Build from Source

Requires `gnome-extensions`, `glib-compile-schemas`, `gettext`, and `python3`:

```bash
git clone https://github.com/mahyardyn/gnome-clipboard-hub.git
cd gnome-clipboard-hub
./build.sh install
# Reload GNOME Shell (logout/login on Wayland, Alt+F2 -> r on X11), then:
gnome-extensions enable clipboard-hub@mahyardyn
```

## Shortcuts

**Global defaults** (customizable in Preferences): `Ctrl+F9` toggle menu, `Ctrl+F8` Private Mode, `Ctrl+F10` clear history, `Ctrl+F11` / `Ctrl+F12` previous/next entry.

**Inside the menu:** `Enter` select, `v` paste, `p` pin/unpin, `t` tag, `e` edit text, `h` preview image, `Delete` remove entry.

## Uninstall & Logs

```bash
gnome-extensions disable clipboard-hub@mahyardyn
gnome-extensions uninstall clipboard-hub@mahyardyn
journalctl -f -o cat /usr/bin/gnome-shell
```

## Development

```bash
./build.sh schemas             # Validate GSettings schema strictly
node --test tests/*.test.js    # Run unit, schema, and boundary tests
./build.sh                     # Pack and verify dist/ bundle
```

## License

[MIT](LICENSE) © 2026 Mahyar Dayani (mahyardyn)

---

## Changelog

### v1.1.0

- **Pinned Drag-and-Drop Reordering:** Added drag handle controls and `PinnedDragController` for reordering pinned entries, backed by the new `enable-pinned-drag-drop` GSettings toggle in Preferences and immutable `reorderPinnedItems` storage persistence.
- **Modular UI & Storage Architecture:** Extracted `AutoClearController`, `PinnedDragController`, `menuChrome`, `tagSheet`, and `prefsReader` out of `indicator.js` and `historyStore.js`, unifying row hover overlays and simplifying `extension.js` / `prefs.js` lifecycle cleanup.
- **Async File I/O & GNOME 45–51 Compatibility:** Standardized `Gio._promisify` async file operations (`load_contents_async` destructuring fix), added GNOME 51 `closeMenu` and `Cogl.Color` compatibility guards, removed `run_dispose()` from `PasteSynthesizer`, and dropped unused `confirmation.js` and E.G.O.-managed `version` metadata for strict E.G.O. compliance.

### v1.0.0

- Initial release of Clipboard Hub (`clipboard-hub@mahyardyn`) for GNOME Shell 45–51 with local text and image history, live search (`Aa` / `.*`), category & tag filters, pinning, inline text editing, Quick Look (`Space`), Private Mode, `.tar.gz` backup/restore, and theme-native GTK4/Libadwaita preferences.
