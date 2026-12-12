#!/usr/bin/env bash
# Build and developer workflow script for Clipboard Hub (clipboard-hub@mahyardyn).
set -euo pipefail
cd "$(dirname "$0")"

UUID="clipboard-hub@mahyardyn"
SCHEMA_XML="schemas/org.gnome.shell.extensions.clipboard-hub.gschema.xml"
POT_FILE="locale/clipboard-hub.pot"
OUT_DIR="dist"
ZIP_PATH="${OUT_DIR}/${UUID}.shell-extension.zip"

require_cmd() {
    command -v "$1" >/dev/null || {
        echo "$1 not found" >&2
        exit 1
    }
}

cmd_schemas() {
    require_cmd glib-compile-schemas
    glib-compile-schemas --strict schemas/
    echo "OK: schemas compiled strictly"
}

cmd_locales() {
    local po_files=()
    while IFS= read -r -d '' f; do
        po_files+=("$f")
    done < <(find locale -type f -name '*.po' -print0 2>/dev/null || true)

    if [ "${#po_files[@]}" -eq 0 ]; then
        echo "No .po files found under locale/; skipping msgfmt"
        return 0
    fi

    require_cmd msgfmt
    for po in "${po_files[@]}"; do
        msgfmt "$po" -o "${po%.po}.mo"
    done
    echo "OK: compiled ${#po_files[@]} locale(s)"
}

cmd_pot() {
    require_cmd xgettext
    mkdir -p locale
    local js_files=(extension.js prefs.js)
    while IFS= read -r -d '' f; do
        js_files+=("$f")
    done < <(find src -type f -name '*.js' -print0 | sort -z)

    xgettext -L JavaScript --from-code=UTF-8 -k_ -kN_ -o "${POT_FILE}" "${js_files[@]}"

    if command -v msgmerge >/dev/null; then
        while IFS= read -r -d '' po; do
            msgmerge --update --backup=none "$po" "${POT_FILE}"
        done < <(find locale -type f -name '*.po' -print0 2>/dev/null || true)
    fi
    echo "OK: updated ${POT_FILE}"
}

cmd_pack() {
    require_cmd gnome-extensions
    require_cmd python3

    cmd_locales

    mkdir -p "${OUT_DIR}"
    rm -f "${ZIP_PATH}" "${UUID}.shell-extension.zip"

    local pack_args=(
        --force
        --schema="${SCHEMA_XML}"
        --extra-source=src
        --extra-source=icons
        --extra-source=LICENSE
        --out-dir="${OUT_DIR}"
    )

    if compgen -G "locale/*/LC_MESSAGES/*.po" >/dev/null; then
        pack_args+=(--podir=locale)
    fi

    gnome-extensions pack "${pack_args[@]}" >/dev/null

    python3 - <<'PY'
import zipfile

zip_path = 'dist/clipboard-hub@mahyardyn.shell-extension.zip'
names = sorted(zipfile.ZipFile(zip_path).namelist())

required = {
    'metadata.json',
    'extension.js',
    'prefs.js',
    'stylesheet.css',
    'LICENSE',
    'schemas/org.gnome.shell.extensions.clipboard-hub.gschema.xml',
    'src/config/prefsReader.js',
    'src/config/schemaKeys.js',
    'src/platform/shellCompat.js',
    'src/platform/virtualPaste.js',
    'src/storage/historyStore.js',
    'src/storage/pinnedOrder.js',
    'src/ui/autoClear.js',
    'src/ui/dragReorder.js',
    'src/ui/entryRow.js',
    'src/ui/icons.js',
    'src/ui/itemDialogs.js',
    'src/ui/indicator.js',
    'src/ui/menuChrome.js',
    'src/ui/tagSheet.js',
    'src/prefs/pages.js',
    'icons/ch-broom-symbolic.svg',
}
forbidden_prefixes = (
    'refrences/',
    'tests/',
    '.agents/',
    '.github/',
    '.git/',
)
forbidden_exact = {
    'AGENTS.md',
    'blueprint.md',
    'README.md',
    'build.sh',
    'schemas/gschemas.compiled',
}

missing = sorted(required - set(names))
assert not missing, f'missing required files in bundle: {missing}'

leaked = [
    n for n in names
    if n in forbidden_exact or n.startswith(forbidden_prefixes)
]
assert not leaked, f'forbidden files leaked into bundle: {leaked}'

print('OK:', zip_path, '->', len(names), 'files verified')
PY
}

cmd_install() {
    cmd_pack
    gnome-extensions install --force "${ZIP_PATH}"
    echo "OK: installed ${ZIP_PATH}"
}

cmd_nested() {
    require_cmd dbus-run-session
    require_cmd gnome-shell
    local flag="--nested"
    if gnome-shell --help 2>&1 | grep -q -- '--devkit'; then
        flag="--devkit"
    fi
    dbus-run-session -- gnome-shell "${flag}" --wayland
}

case "${1:-pack}" in
    pack)    cmd_pack ;;
    schemas) cmd_schemas ;;
    locales) cmd_locales ;;
    pot)     cmd_pot ;;
    install) cmd_install ;;
    nested)  cmd_nested ;;
    *)
        echo "Usage: $0 [pack|schemas|locales|pot|install|nested]" >&2
        exit 2
        ;;
esac
