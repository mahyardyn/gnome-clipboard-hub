import Clutter from 'gi://Clutter';
import * as Config from 'resource:///org/gnome/shell/misc/config.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';

export const SHELL_MAJOR = Number.parseInt(Config.PACKAGE_VERSION.split('.')[0], 10);

export function boxLayoutProps(vertical = true) {
    if (SHELL_MAJOR >= 48) {
        return {
            orientation: vertical
                ? Clutter.Orientation.VERTICAL
                : Clutter.Orientation.HORIZONTAL,
        };
    }
    return { vertical };
}

export function setStageCursor(cursor) {
    global.display.set_cursor(cursor);
}

export function closeMenu(menu, animate = true) {
    if (SHELL_MAJOR >= 51)
        menu.close({ animate });
    else
        menu.close(animate);
}

export function createNotificationSource(title, iconName) {
    if (SHELL_MAJOR >= 46)
        return new MessageTray.Source({ title, iconName });
    return new MessageTray.Source(title, iconName);
}

export function createNotification(source, title, body) {
    if (SHELL_MAJOR >= 46) {
        return new MessageTray.Notification({
            source,
            body,
            isTransient: true,
        });
    }
    const notif = new MessageTray.Notification(source, title, body);
    notif.setTransient(true);
    return notif;
}

export function updateNotificationBody(notification, title, body) {
    if (SHELL_MAJOR >= 46) {
        notification.body = body;
        notification.clearActions();
    } else {
        notification.update(title, body, { clear: true });
    }
}

export function pushNotification(source, notification) {
    if (SHELL_MAJOR >= 46)
        source.addNotification(notification);
    else
        source.showNotification(notification);
}
