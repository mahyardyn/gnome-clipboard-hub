import Gio from 'gi://Gio';
import St from 'gi://St';

let iconsDir = null;
const giconCache = new Map();

function getIconsDir() {
    if (!iconsDir) {
        iconsDir = Gio.File.new_for_uri(import.meta.url)
            .get_parent()
            .get_parent()
            .get_parent()
            .get_child('icons');
    }
    return iconsDir;
}

export function getSymbolicGicon(name) {
    let gicon = giconCache.get(name);
    if (!gicon) {
        gicon = new Gio.FileIcon({ file: getIconsDir().get_child(`${name}.svg`) });
        giconCache.set(name, gicon);
    }
    return gicon;
}

export function clearIconCache() {
    giconCache.clear();
    iconsDir = null;
}

export function createSymbolicIcon(name, styleClass = 'system-status-icon', iconSize = 15) {
    return new St.Icon({
        gicon: getSymbolicGicon(name),
        style_class: styleClass,
        icon_size: iconSize,
    });
}
