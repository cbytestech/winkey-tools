// extension/picker.js
// Emoji + GIF picker (Windows' Win+. panel). Opens at the mouse on Win+; (no Shift).
// Emoji tab: bundled list (emoji.json), search, recents. GIF tab: GIPHY search with your own key.
// Picking pastes into the window you were in, same as the clipboard list.

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import Soup from 'gi://Soup';
import St from 'gi://St';

// Optional: animated preview of the highlighted GIF. If these can't load, previews stay still.
let Cogl = null, GdkPixbuf = null;
try {
    Cogl = (await import('gi://Cogl')).default;
    GdkPixbuf = (await import('gi://GdkPixbuf')).default;
} catch (e) {
    console.warn(`winkey-tools: animated previews off (${e.message})`);
}

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {ensureActorVisibleInScrollView} from 'resource:///org/gnome/shell/misc/animationUtils.js';

const COLS = 8;
const GIF_COLS = 2;
const GROUP_ICONS = ['😀', '🐻', '🍔', '🚗', '⚽', '💡', '❤️', '🏁'];
const MAX_RECENT = 24;
const MAX_RECENT_GIFS = 4;
const GIF_TILE_W = 164;
const GIF_TILE_H = 110;
const SEARCH_DELAY_MS = 450;
const GIPHY = 'https://api.giphy.com/v1/gifs';

function vbox(params = {}) {
    try {
        return new St.BoxLayout({...params, orientation: Clutter.Orientation.VERTICAL});
    } catch {
        return new St.BoxLayout({...params, vertical: true});
    }
}

export class Picker {
    constructor(ext) {
        this._ext = ext;
        this._grab = null;
        this._tab = 'emoji';
        this._cells = [];
        this._selected = 0;
        this._cols = COLS;
        this._searchId = 0;
        this._session = null;
        this._cacheDir = GLib.build_filenamev([GLib.get_user_cache_dir(), 'winkey-tools', 'gifs']);  // thumbnails
        this._data = null;

        // full-screen catcher: a click outside the panel closes the picker
        this._backdrop = new St.Widget({reactive: true, x: 0, y: 0, style_class: 'clip-backdrop'});
        this._backdrop.connect('button-press-event', (_a, event) => {
            const [x, y] = event.get_coords();
            const [px, py] = this._panel.get_transformed_position();
            const [pw, ph] = this._panel.get_transformed_size();
            if (x < px || y < py || x > px + pw || y > py + ph)
                this.close();
            return Clutter.EVENT_PROPAGATE;
        });

        this._panel = vbox({style_class: 'picker-popup'});
        this._backdrop.add_child(this._panel);

        // top row: Emoji | GIF tabs (like Windows' Win+. panel)
        const tabs = new St.BoxLayout({style_class: 'picker-tabs'});
        this._tabButtons = {};
        for (const [id, label] of [['emoji', '😀'], ['gif', 'GIF']]) {
            const b = new St.Button({style_class: `picker-tab picker-tab-${id}`, label, can_focus: false});
            b.connect('clicked', () => this._setTab(id));
            this._tabButtons[id] = b;
            tabs.add_child(b);
        }
        this._panel.add_child(tabs);

        // search box with the accent underline
        const searchRow = new St.BoxLayout({style_class: 'picker-search'});
        searchRow.add_child(new St.Icon({icon_name: 'system-search-symbolic', icon_size: 14, style_class: 'picker-search-icon', y_align: Clutter.ActorAlign.CENTER}));
        this._entry = new St.Entry({style_class: 'picker-entry', can_focus: true, x_expand: true});
        this._entry.clutter_text.connect('text-changed', () => this._onText());
        this._entry.clutter_text.connect('key-press-event', (_a, event) => this._onKey(event));
        searchRow.add_child(this._entry);
        this._panel.add_child(searchRow);

        // category strip (emoji tab only)
        this._cats = new St.BoxLayout({style_class: 'picker-cats'});
        this._catButtons = [];
        const recentBtn = new St.Button({style_class: 'picker-cat', can_focus: false, x_expand: true,
            child: new St.Icon({icon_name: 'document-open-recent-symbolic', icon_size: 16})});
        recentBtn.connect('clicked', () => this._jumpTo(-1));
        this._cats.add_child(recentBtn);
        GROUP_ICONS.forEach((ic, i) => {
            const b = new St.Button({style_class: 'picker-cat', label: ic, can_focus: false, x_expand: true});
            b.connect('clicked', () => this._jumpTo(i));
            this._cats.add_child(b);
        });
        this._panel.add_child(this._cats);

        this._caption = new St.Label({style_class: 'picker-caption', text: ''});
        this._panel.add_child(this._caption);

        this._status = new St.Label({style_class: 'picker-status', visible: false});
        this._panel.add_child(this._status);

        this._grid = vbox({style_class: 'picker-grid'});
        this._scroll = new St.ScrollView({
            style_class: 'picker-scroll', hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC, overlay_scrollbars: true, y_expand: true,
        });
        this._scroll.add_child(this._grid);
        this._panel.add_child(this._scroll);

        this._panel.add_child(new St.Label({
            style_class: 'picker-footer',
            text: _('Arrows move · Enter paste · Tab Emoji/GIF · Esc close'),
        }));
    }

    get isOpen() {
        return this._grab !== null;
    }

    _emojiData() {
        if (!this._data) {
            const file = Gio.File.new_for_path(GLib.build_filenamev([this._ext.path, 'emoji.json']));
            const [, bytes] = file.load_contents(null);
            this._data = JSON.parse(new TextDecoder().decode(bytes));
        }
        return this._data;
    }

    open(tab = null) {
        if (this.isOpen)
            return;
        this._target = global.display.focus_window;
        this._entry.text = '';
        this._setTab(tab ?? this._tab, true);

        Main.layoutManager.uiGroup.add_child(this._backdrop);
        this._backdrop.set_size(global.stage.width, global.stage.height);
        this._place();
        this._grab = Main.pushModal(this._backdrop);
        if (!this._grab) {
            Main.layoutManager.uiGroup.remove_child(this._backdrop);
            return;
        }
        global.stage.set_key_focus(this._entry.clutter_text);
    }

    close() {
        if (!this.isOpen)
            return;
        this._searchCancel();
        this._stopAnim();
        if (this._prefetchId) {
            GLib.source_remove(this._prefetchId);
            this._prefetchId = 0;
        }
        Main.popModal(this._grab);
        this._grab = null;
        Main.layoutManager.uiGroup.remove_child(this._backdrop);
    }

    _place() {
        const [mx, my] = global.get_pointer();
        const area = Main.layoutManager.getWorkAreaForMonitor(global.display.get_current_monitor());
        const [, natW] = this._panel.get_preferred_width(-1);
        const [, natH] = this._panel.get_preferred_height(natW);
        this._panel.set_position(
            Math.round(Math.max(area.x + 8, Math.min(mx, area.x + area.width - natW - 8))),
            Math.round(Math.max(area.y + 8, Math.min(my, area.y + area.height - natH - 8))));
    }

    _setTab(id, silent = false) {
        this._tab = id;
        for (const [k, b] of Object.entries(this._tabButtons)) {
            if (k === id)
                b.add_style_pseudo_class('checked');
            else
                b.remove_style_pseudo_class('checked');
        }
        this._entry.hint_text = id === 'emoji' ? _('Search emoji') : _('Search GIPHY');
        this._cats.visible = id === 'emoji';
        this._entry.text = '';
        this._cols = id === 'emoji' ? COLS : GIF_COLS;
        this._selected = 0;
        if (id === 'emoji')
            this._fillEmoji();
        else
            this._fillGifs('');
        if (!silent && this.isOpen)
            global.stage.set_key_focus(this._entry.clutter_text);
    }

    _onText() {
        this._selected = 0;
        if (this._tab === 'emoji') {
            this._fillEmoji();
        } else {
            this._searchCancel();
            this._searchId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SEARCH_DELAY_MS, () => {
                this._searchId = 0;
                this._fillGifs(this._entry.text.trim());
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    _searchCancel() {
        if (this._searchId) {
            GLib.source_remove(this._searchId);
            this._searchId = 0;
        }
    }

    _clearGrid() {
        this._grid.destroy_all_children();
        this._stopAnim();
        this._cells = [];
        this._rowBox = null;
        this._groupStart = {};
    }

    _addCell(actor, onPick) {
        const i = this._cells.length;
        if (i % this._cols === 0) {
            this._rowBox = new St.BoxLayout({style_class: 'picker-row'});
            this._grid.add_child(this._rowBox);
        }
        this._rowBox.add_child(actor);
        if (onPick)
            actor.connect('clicked', () => onPick());
        actor.connect('notify::hover', () => {
            if (actor.hover && onPick) {
                this._selected = this._cells.findIndex(c => c.actor === actor);
                this._highlight(false);
            }
        });
        this._cells.push({actor, onPick});
    }

    _setStatus(text) {
        this._status.visible = !!text;
        this._status.text = text ?? '';
    }

    // ---- emoji ----
    _fillEmoji() {
        this._clearGrid();
        this._cols = COLS;
        const q = this._entry.text.trim().toLowerCase();
        const data = this._emojiData();
        const recent = this._ext.settings.get_strv('recent-emoji');
        const entries = [];  // [char, group or -1]
        if (q) {
            const words = q.split(/\s+/);
            data.emoji.filter(e => words.every(w => e[1].includes(w))).forEach(e => entries.push([e[0], e[2]]));
            this._caption.text = _('Search results');
        } else {
            recent.forEach(c => entries.push([c, -1]));
            data.groups.forEach((_n, g) => data.emoji.filter(e => e[2] === g).forEach(e => entries.push([e[0], g])));
            this._caption.text = recent.length ? _('Recently used') : _('Smileys & people');
        }
        this._setStatus(entries.length ? null : _('Nothing matches'));
        let last = null;
        for (const [ch, g] of entries.slice(0, 700)) {
            const b = new St.Button({style_class: 'picker-emoji', label: ch, can_focus: false});
            if (!q && g !== last) {
                // start each group on a new row so the category buttons can jump to it
                while (this._cells.length % this._cols !== 0)
                    this._addCell(new St.Button({style_class: 'picker-emoji', reactive: false}), null);
                this._groupStart[g] = this._cells.length;
                last = g;
            }
            this._addCell(b, () => this._pickEmoji(ch));
        }
        this._highlight();
    }

    _jumpTo(group) {
        const idx = this._groupStart[group];
        const cell = idx !== undefined ? this._cells[idx] : null;
        if (!cell)
            return;
        this._entry.text = '';
        const data = this._emojiData();
        this._caption.text = group === -1 ? _('Recently used') : data.groups[group];
        GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._scroll.vadjustment.value = cell.actor.get_parent().get_y();
            return GLib.SOURCE_REMOVE;
        });
    }

    _pickEmoji(ch) {
        const recent = [ch, ...this._ext.settings.get_strv('recent-emoji').filter(c => c !== ch)].slice(0, MAX_RECENT);
        this._ext.settings.set_strv('recent-emoji', recent);
        const target = this._target;
        this.close();
        this._ext.pasteText(ch, target);
    }

    // ---- GIF ----
    _httpSession() {
        if (!this._session) {
            this._session = new Soup.Session({timeout: 15});
            this._session.user_agent = 'WINkey tools';
        }
        return this._session;
    }

    _fillGifs(query) {
        this._clearGrid();
        this._cols = GIF_COLS;
        this._caption.text = query ? _('GIPHY results') : _('Trending on GIPHY');
        const key = this._ext.settings.get_string('gif-api-key').trim();
        if (!key) {
            this._setStatus(_('GIFs need a free GIPHY API key. Open Settings (top bar icon) and paste it in.'));
            return;
        }
        this._setStatus(_('Loading…'));
        const url = query
            ? `${GIPHY}/search?api_key=${encodeURIComponent(key)}&q=${encodeURIComponent(query)}&limit=18&rating=pg-13`
            : `${GIPHY}/trending?api_key=${encodeURIComponent(key)}&limit=18&rating=pg-13`;
        const myTab = this._tab;
        const ticket = (this._ticket = (this._ticket ?? 0) + 1);
        const msg = Soup.Message.new('GET', url);
        this._httpSession().send_and_read_async(msg, GLib.PRIORITY_DEFAULT, null, (s, res) => {
            if (ticket !== this._ticket || this._tab !== myTab || !this.isOpen)
                return;
            try {
                const bytes = s.send_and_read_finish(res);
                if (msg.get_status() !== Soup.Status.OK)
                    throw new Error(msg.get_status() === Soup.Status.FORBIDDEN || msg.get_status() === Soup.Status.UNAUTHORIZED
                        ? _('GIPHY refused the key. Check it in Settings.') : `HTTP ${msg.get_status()}`);
                const json = JSON.parse(new TextDecoder().decode(bytes.get_data()));
                this._showGifs(json.data ?? [], ticket, query);
            } catch (e) {
                this._setStatus(`${_('Could not load GIFs')}: ${e.message}`);
            }
        });
    }

    _recentGifs() {
        return this._ext.settings.get_strv('recent-gifs').map(j => {
            try { return JSON.parse(j); } catch { return null; }
        }).filter(Boolean);
    }

    _showGifs(items, ticket, query) {
        this._clearGrid();
        GLib.mkdir_with_parents(this._cacheDir, 0o700);
        const found = items.map(g => ({
            id: g.id,
            thumbUrl: g.images?.fixed_width_small_still?.url ?? g.images?.fixed_width_small?.url,
            link: g.url ?? g.images?.original?.url,
            gifUrl: g.images?.fixed_height?.url ?? g.images?.downsized?.url ?? g.images?.original?.url ?? null,
            urls: {
                small: g.images?.fixed_height_small?.url,
                medium: g.images?.fixed_height?.url,
                large: g.images?.original?.url,
            },
            ratio: (+g.images?.fixed_width_small_still?.height / +g.images?.fixed_width_small_still?.width) || 0,
        })).filter(g => g.thumbUrl && g.link);
        // like Windows: the last few GIFs you sent come first (not while searching)
        const recent = query ? [] : this._recentGifs();
        const list = [...recent, ...found.filter(g => !recent.some(r => r.id === g.id))];
        this._setStatus(list.length ? null : _('No GIFs found'));
        if (recent.length)
            this._caption.text = _('Recently used and trending');
        for (const g of list) {
            // tile takes the GIF's own shape (older saved recents have no ratio: default tile)
            const h = g.ratio ? Math.round(Math.max(70, Math.min(230, GIF_TILE_W * g.ratio))) : GIF_TILE_H;
            const size = `width: ${GIF_TILE_W}px; height: ${h}px;`;
            const b = new St.Button({style_class: 'picker-gif', can_focus: false, style: size});
            this._addCell(b, () => this._pickGif(g));
            this._cells[this._cells.length - 1].gifUrl = g.gifUrl;
            // fill the tile exactly unless its height was clamped (very wide or tall GIFs keep their shape)
            this._cells[this._cells.length - 1].fill = !g.ratio || Math.abs(h - GIF_TILE_W * g.ratio) < 1.5;
            this._loadThumb(b, g.thumbUrl, g.id, ticket, size);
        }
        this._highlight();
    }

    _loadThumb(button, url, id, ticket, size) {
        const path = GLib.build_filenamev([this._cacheDir, `${id}.png`]);
        const apply = () => {
            if (ticket === this._ticket)
                button.style = `${size} background-image: url("${Gio.File.new_for_path(path).get_uri()}"); background-size: cover;`;
        };
        if (GLib.file_test(path, GLib.FileTest.EXISTS)) {
            apply();
            return;
        }
        const msg = Soup.Message.new('GET', url);
        this._httpSession().send_and_read_async(msg, GLib.PRIORITY_DEFAULT, null, (s, res) => {
            try {
                const bytes = s.send_and_read_finish(res);
                if (msg.get_status() !== Soup.Status.OK)
                    return;
                Gio.File.new_for_path(path).replace_contents(bytes.get_data(), null, false, Gio.FileCreateFlags.PRIVATE, null);
                apply();
            } catch (e) {
                // thumbnail failed: leave the tile blank, the GIF can still be picked
            }
        });
    }

    _pickGif(g) {
        const recent = [g, ...this._recentGifs().filter(r => r.id !== g.id)].slice(0, MAX_RECENT_GIFS);
        this._ext.settings.set_strv('recent-gifs', recent.map(r => JSON.stringify(r)));
        const target = this._target;
        this.close();
        // older saved recents have no urls: they paste at the medium size
        this._ext.pasteGif(g.link, g.urls?.[this._ext.settings.get_string('gif-size')] ?? g.gifUrl, target);
    }

    // ---- keys ----
    _highlight(scroll = true) {
        this._cells.forEach((c, i) => {
            if (i === this._selected)
                c.actor.add_style_pseudo_class('selected');
            else
                c.actor.remove_style_pseudo_class('selected');
        });
        const cur = this._cells[this._selected];
        if (cur && scroll)
            ensureActorVisibleInScrollView(this._scroll, cur.actor);
        this._queuePrefetch(cur);
    }

    // Once a GIF has been highlighted for a moment, download it (so picking it pastes at once) and animate it.
    _queuePrefetch(cell) {
        if (this._prefetchId) {
            GLib.source_remove(this._prefetchId);
            this._prefetchId = 0;
        }
        this._stopAnim();
        if (!cell?.gifUrl || this._tab !== 'gif')
            return;
        this._prefetchId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 200, () => {
            this._prefetchId = 0;
            this._ext.fetchGif(cell.gifUrl, (path, _bytes, error) => {
                if (!error && this.isOpen && this._cells[this._selected] === cell)
                    this._startAnim(cell, path);
            });
            return GLib.SOURCE_REMOVE;
        });
    }

    _startAnim(cell, path) {
        if (!this._ext.settings.get_boolean('animate-previews') || !Cogl || !GdkPixbuf || this._animTimer)
            return;
        try {
            const iter = GdkPixbuf.PixbufAnimation.new_from_file(path).get_iter(null);
            const first = iter.get_pixbuf();
            // the size must be set up front: an ImageContent without one aborts the whole shell
            const image = new St.ImageContent({preferred_width: first.get_width(), preferred_height: first.get_height()});
            const actor = new Clutter.Actor({
                content: image, content_gravity: cell.fill ? Clutter.ContentGravity.RESIZE_FILL : Clutter.ContentGravity.RESIZE_ASPECT, x_expand: true, y_expand: true,
            });
            cell.actor.set_child(actor);
            this._animCell = cell;
            const step = () => {
                const f = iter.get_pixbuf();
                image.set_bytes(global.stage.context.get_backend().get_cogl_context(), f.read_pixel_bytes(), f.get_has_alpha() ? Cogl.PixelFormat.RGBA_8888 : Cogl.PixelFormat.RGB_888,
                    f.get_width(), f.get_height(), f.get_rowstride());
                actor.queue_redraw();
                this._animTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.max(20, iter.get_delay_time()), () => {
                    this._animTimer = 0;
                    iter.advance(null);
                    step();
                    return GLib.SOURCE_REMOVE;
                });
            };
            step();
        } catch (e) {
            console.warn(`winkey-tools: preview failed (${e.message})`);
            this._stopAnim();
        }
    }

    _stopAnim() {
        if (this._animTimer) {
            GLib.source_remove(this._animTimer);
            this._animTimer = 0;
        }
        this._animCell?.actor.set_child(null);
        this._animCell = null;
    }

    _move(delta) {
        if (!this._cells.length)
            return;
        let i = this._selected;
        for (;;) {  // skip the blank filler cells that pad each emoji group
            const n = i + delta;
            if (n < 0 || n >= this._cells.length)
                break;
            i = n;
            if (this._cells[i].onPick)
                break;
        }
        if (this._cells[i]?.onPick)
            this._selected = i;
        this._highlight();
    }

    _onKey(event) {
        const sym = event.get_key_symbol();
        const mods = event.get_state();
        const superDown = mods & Clutter.ModifierType.MOD4_MASK;
        if (sym === Clutter.KEY_Escape || (superDown && (sym === Clutter.KEY_semicolon || sym === Clutter.KEY_colon))) {
            this.close();
        } else if (sym === Clutter.KEY_Tab || sym === Clutter.KEY_ISO_Left_Tab) {
            this._setTab(this._tab === 'emoji' ? 'gif' : 'emoji');
        } else if (sym === Clutter.KEY_Right) {
            this._move(1);
        } else if (sym === Clutter.KEY_Left) {
            this._move(-1);
        } else if (sym === Clutter.KEY_Down) {
            this._move(this._cols);
        } else if (sym === Clutter.KEY_Up) {
            this._move(-this._cols);
        } else if (sym === Clutter.KEY_Return || sym === Clutter.KEY_KP_Enter) {
            this._cells[this._selected]?.onPick?.();
        } else {
            return Clutter.EVENT_PROPAGATE;
        }
        return Clutter.EVENT_STOP;
    }

    destroy() {
        this.close();
        this._ticket = -1;
        this._session?.abort();
        this._session = null;
        this._backdrop.destroy();
        try {
            const dir = Gio.File.new_for_path(this._cacheDir);
            const en = dir.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
            let info;
            while ((info = en.next_file(null)))
                dir.get_child(info.get_name()).delete(null);
        } catch (e) {
            // no cache yet
        }
    }
}
