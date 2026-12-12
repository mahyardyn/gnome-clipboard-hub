import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import { SchemaKey } from '../config/schemaKeys.js';
import { reorderPinnedItems } from './pinnedOrder.js';

const { EXISTS, IS_DIR } = GLib.FileTest;
const { NONE, NOFOLLOW_SYMLINKS } = Gio.FileQueryInfoFlags;
const { OVERWRITE } = Gio.FileCopyFlags;

Gio._promisify(Gio.File.prototype, 'load_contents_async');
Gio._promisify(Gio.File.prototype, 'query_info_async');
Gio._promisify(Gio.File.prototype, 'move_async');
Gio._promisify(Gio.File.prototype, 'replace_async');
Gio._promisify(Gio.File.prototype, 'enumerate_children_async');
Gio._promisify(Gio.File.prototype, 'delete_async');
Gio._promisify(Gio.FileEnumerator.prototype, 'next_files_async');
Gio._promisify(Gio.OutputStream.prototype, 'write_bytes_async');
Gio._promisify(Gio.OutputStream.prototype, 'close_async');

function logStoreError(message, err) {
    if (err instanceof GLib.Error && err.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
        return;
    console.error(`Clipboard Hub: ${message}`, err);
}

async function readFileBytes(file, cancellable = null) {
    // Gio._promisify strips the leading boolean status and resolves to [contents, etag].
    const [bytes] = await file.load_contents_async(cancellable);
    return bytes;
}

function statFile(file, attributes = '*', flags = NONE, cancellable = null) {
    return file.query_info_async(attributes, flags, GLib.PRIORITY_DEFAULT, cancellable);
}

function moveFile(source, destination, cancellable = null) {
    return source.move_async(destination, OVERWRITE, GLib.PRIORITY_DEFAULT, cancellable, null);
}

export class HistoryItem {
    #mime;
    #bytes;
    #pinned;
    #tag = null;
    #timestamp;
    #hashCache = null;
    #textCache = null;

    static isTextMime(mime) {
        return mime.startsWith('text/') || mime === 'STRING' || mime === 'UTF8_STRING';
    }

    static async deserialize(record, cancellable = null) {
        const mime = record.mimetype || 'text/plain;charset=utf-8';
        const pinned = Boolean(record.favorite);
        let timestamp = record.timestamp ?? null;
        let bytes;

        if (HistoryItem.isTextMime(mime)) {
            bytes = new TextEncoder().encode(record.contents);
        } else {
            const path = record.contents;
            if (!GLib.file_test(path, EXISTS))
                return null;

            const file = Gio.File.new_for_path(path);
            let contentType = null;
            try {
                const info = await statFile(file, 'standard::content-type,time::modified', NONE, cancellable);
                contentType = info.get_content_type();
                if (!timestamp) {
                    const mtimeSec = info.get_attribute_uint64('time::modified');
                    if (mtimeSec > 0)
                        timestamp = mtimeSec * 1000;
                }
            } catch (err) {
                logStoreError('failed to inspect cached blob', err);
            }

            if (contentType && !contentType.startsWith('image/') && !contentType.startsWith('text/'))
                bytes = new TextEncoder().encode(path);
            else
                bytes = await readFileBytes(file, cancellable);
        }

        const item = new HistoryItem(mime, bytes, pinned, timestamp);
        if (record.tag)
            item.tag = record.tag;
        return item;
    }

    constructor(mime, bytes, pinned = false, timestamp = Date.now()) {
        this.#mime = mime;
        this.#bytes = bytes;
        this.#pinned = Boolean(pinned);
        this.#timestamp = Number.isFinite(timestamp) ? timestamp : null;
    }

    get timestamp() {
        return this.#timestamp;
    }

    get id() {
        return String(this.digest());
    }

    get mime() {
        return this.#mime;
    }

    get pinned() {
        return this.#pinned;
    }

    set pinned(value) {
        this.#pinned = Boolean(value);
    }

    get tag() {
        return this.#tag;
    }

    set tag(value) {
        this.#tag = value || null;
    }

    get isText() {
        return HistoryItem.isTextMime(this.#mime);
    }

    get isImage() {
        return this.#mime.startsWith('image/');
    }

    text() {
        if (this.isImage)
            return `[Image ${this.digest()}]`;
        return (this.#textCache ??= new TextDecoder().decode(this.#bytes));
    }

    replaceText(value) {
        if (!this.isText)
            return;
        this.#bytes = new TextEncoder().encode(value);
        this.#hashCache = null;
        this.#textCache = null;
    }

    toBytes() {
        return GLib.Bytes.new(this.#bytes);
    }

    matches(other) {
        return this.text() === other.text();
    }

    digest() {
        return (this.#hashCache ??= GLib.Bytes.new(this.#bytes).hash());
    }
}

export class HistoryStore {
    #flushing = false;
    #queuedJson = null;
    #pendingBlobs = new Map();
    #cancellable = new Gio.Cancellable();

    constructor({ settings, uuid }) {
        this.settings = settings;
        this.baseDir = `${GLib.get_user_cache_dir()}/${uuid}`;
        this.indexPath = `${this.baseDir}/history.json`;
        this.backupPath = `${this.indexPath}~`;
    }

    destroy() {
        this.#cancellable.cancel();
        this.#queuedJson = null;
        this.#pendingBlobs.clear();
    }

    saveAll(items) {
        const serialized = [];
        for (const item of items) {
            const record = {
                favorite: item.pinned,
                mimetype: item.mime,
            };

            if (item.isText) {
                record.contents = item.text();
            } else if (item.isImage) {
                record.contents = this.blobPath(item);
                this.persistBlob(item);
            }

            if (item.tag)
                record.tag = item.tag;
            if (item.timestamp)
                record.timestamp = item.timestamp;

            serialized.push(record);
        }

        // Coalesce concurrent writes so an earlier slow write cannot overwrite newer state.
        this.#queuedJson = JSON.stringify(serialized);
        if (!this.#flushing)
            this.#flushNext();
    }

    reorderPinned(items, fromId, toIndex) {
        const { items: nextItems, changed } = reorderPinnedItems(items, fromId, toIndex);
        if (!changed)
            return { items: nextItems, changed: false };

        const persistPinnedOnly = this.settings.get_boolean(SchemaKey.PERSIST_PINNED_ONLY);
        this.saveAll(persistPinnedOnly ? nextItems.filter(item => item.pinned) : nextItems);
        return { items: nextItems, changed: true };
    }

    #flushNext() {
        const payload = new GLib.Bytes(this.#queuedJson);
        this.#queuedJson = null;
        this.#flushing = true;

        GLib.mkdir_with_parents(this.baseDir, 0o775);

        const target = Gio.File.new_for_path(this.indexPath);
        target.replace_contents_bytes_async(
            payload,
            null,
            false,
            Gio.FileCreateFlags.REPLACE_DESTINATION,
            this.#cancellable,
            (obj, res) => {
                try {
                    obj.replace_contents_finish(res);
                } catch (err) {
                    logStoreError('failed to persist history index', err);
                }

                this.#flushing = false;
                if (this.#queuedJson !== null && !this.#cancellable.is_cancelled())
                    this.#flushNext();
            }
        );
    }

    async loadAll() {
        if (!GLib.file_test(this.indexPath, EXISTS))
            return [];

        const file = Gio.File.new_for_path(this.indexPath);
        const maxMb = this.settings.get_int(SchemaKey.CACHE_MAX_MB);

        let oversized = false;
        let source = file;

        try {
            const info = await statFile(file, 'standard::size', NONE, this.#cancellable);
            oversized = info.get_size() >= maxMb * 1024 * 1024;
            if (oversized) {
                source = Gio.File.new_for_path(this.backupPath);
                await moveFile(file, source, this.#cancellable);
            }
        } catch (err) {
            logStoreError('failed to stat history index', err);
        }

        let rawBytes;
        try {
            rawBytes = await readFileBytes(source, this.#cancellable);
        } catch (err) {
            logStoreError('failed to load history index', err);
            return [];
        }

        let records = [];
        const rawText = new TextDecoder().decode(rawBytes);
        if (rawText.trim().length > 0) {
            try {
                const parsed = JSON.parse(rawText);
                if (!Array.isArray(parsed))
                    throw new Error('history index is not an array');
                records = parsed;
            } catch (err) {
                logStoreError(`invalid history index, resetting: ${err.message}`, err);
                if (!oversized) {
                    try {
                        await moveFile(file, Gio.File.new_for_path(this.backupPath), this.#cancellable);
                    } catch (backupErr) {
                        logStoreError('failed to back up history index', backupErr);
                    }
                }
            }
        }

        const items = (await Promise.all(records.map(r => HistoryItem.deserialize(r, this.#cancellable))))
            .filter(item => item !== null);

        if (oversized) {
            const pinned = items.filter(item => item.pinned);
            this.saveAll(pinned);
            return pinned;
        }

        const limit = this.settings.get_int(SchemaKey.HISTORY_LIMIT);
        let overflow = items.filter(item => !item.pinned).length - limit;
        if (overflow <= 0)
            return items;

        return items.filter(item => {
            if (overflow > 0 && !item.pinned) {
                overflow--;
                return false;
            }
            return true;
        });
    }

    async loadArchiveDir(directory) {
        const indexName = GLib.file_test(`${directory}/history.json`, EXISTS)
            ? 'history.json'
            : 'registry.txt';

        const rawBytes = await readFileBytes(
            Gio.File.new_for_path(`${directory}/${indexName}`),
            this.#cancellable
        );
        const parsed = JSON.parse(new TextDecoder().decode(rawBytes));
        if (!Array.isArray(parsed))
            throw new Error('Archive index must be an array');

        const safeRecords = [];
        for (const record of parsed) {
            if (!record || typeof record.contents !== 'string')
                continue;
            if (HistoryItem.isTextMime(record.mimetype || 'text/plain')) {
                safeRecords.push(record);
                continue;
            }

            record.contents = `${directory}/${GLib.path_get_basename(record.contents)}`;
            try {
                const info = await statFile(
                    Gio.File.new_for_path(record.contents),
                    'standard::type',
                    NOFOLLOW_SYMLINKS,
                    this.#cancellable
                );
                if (info.get_file_type() === Gio.FileType.REGULAR)
                    safeRecords.push(record);
            } catch {
                // Skip unreadable or non-regular image entries
            }
        }

        const items = await Promise.all(safeRecords.map(r => HistoryItem.deserialize(r, this.#cancellable)));
        return items.filter(item => item !== null);
    }

    blobPath(item) {
        return `${this.baseDir}/${item.digest()}`;
    }

    async createPreviewIcon(item) {
        if (!item.isImage)
            return null;

        const path = this.blobPath(item);
        if (!GLib.file_test(path, EXISTS))
            await this.persistBlob(item);

        return new St.Icon({ gicon: Gio.icon_new_for_string(path) });
    }

    async loadPreviewTexture(item) {
        if (!item.isImage)
            return null;

        const path = this.blobPath(item);
        if (!GLib.file_test(path, EXISTS))
            await this.persistBlob(item);

        const file = Gio.File.new_for_path(path);
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        return St.TextureCache.get_default().load_file_async(file, -1, -1, scale, 1.0);
    }

    async loadThumbnail(item) {
        if (!item.isImage)
            return null;

        const path = this.blobPath(item);
        if (!GLib.file_test(path, EXISTS))
            await this.persistBlob(item);

        let imgW = 0;
        let imgH = 0;
        let formatName = null;
        try {
            const [format, w, h] = GdkPixbuf.Pixbuf.get_file_info(path);
            imgW = w || 0;
            imgH = h || 0;
            formatName = format ? format.get_name().toUpperCase() : null;
        } catch {
            // Fall back to mime-derived label if header probe fails
        }

        return {
            path,
            icon: new St.Widget({
                width: 60,
                height: 40,
                style: `background-image: url("file://${encodeURI(path)}"); background-size: cover; background-position: center top; border-radius: 6px; border: 1px solid rgba(128, 128, 128, 0.22);`,
            }),
            width: imgW,
            height: imgH,
            formatName,
            bytesSize: item.toBytes().get_size(),
        };
    }

    async persistBlob(item) {
        const path = this.blobPath(item);
        if (this.#pendingBlobs.has(path))
            return this.#pendingBlobs.get(path);
        if (GLib.file_test(path, EXISTS))
            return;

        const writePromise = (async () => {
            GLib.mkdir_with_parents(this.baseDir, 0o775);
            const file = Gio.File.new_for_path(path);
            const stream = await file.replace_async(
                null,
                false,
                Gio.FileCreateFlags.NONE,
                GLib.PRIORITY_DEFAULT,
                this.#cancellable
            );
            await stream.write_bytes_async(item.toBytes(), GLib.PRIORITY_DEFAULT, this.#cancellable);
            await stream.close_async(GLib.PRIORITY_DEFAULT, this.#cancellable);
        })().finally(() => this.#pendingBlobs.delete(path));

        this.#pendingBlobs.set(path, writePromise);
        return writePromise;
    }

    async removeBlob(item) {
        const file = Gio.File.new_for_path(this.blobPath(item));
        try {
            await file.delete_async(GLib.PRIORITY_DEFAULT, this.#cancellable);
        } catch (err) {
            logStoreError('failed to remove cached blob', err);
        }
    }

    async purgeAll() {
        if (!GLib.file_test(this.baseDir, IS_DIR))
            return;

        try {
            const dir = Gio.File.new_for_path(this.baseDir);
            const iter = await dir.enumerate_children_async(
                'standard::name',
                NONE,
                GLib.PRIORITY_DEFAULT,
                this.#cancellable
            );

            while (!this.#cancellable.is_cancelled()) {
                const batch = await iter.next_files_async(20, GLib.PRIORITY_DEFAULT, this.#cancellable);
                if (batch.length === 0)
                    break;

                await Promise.all(
                    batch.map(info => iter.get_child(info).delete_async(GLib.PRIORITY_DEFAULT, this.#cancellable))
                );
            }
        } catch (err) {
            logStoreError('failed to purge cache directory', err);
        }
    }
}
