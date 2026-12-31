/* IHAA IPTV TV - shared core logic (browser + Node tests). ES2019. */
(function (global) {
  'use strict';

  function trimSlash(s) { return String(s || '').replace(/\/+$/, ''); }

  function parseAttrs(s) {
    var out = {}, re = /([\w-]+)="([^"]*)"/g, m;
    while ((m = re.exec(s)) !== null) out[m[1]] = m[2];
    return out;
  }

  function guessKind(group, name, url) {
    var g = (group + ' ' + name).toLowerCase();
    if (/\b(series|season|episode|s\d{1,2}e\d{1,2})\b/.test(g)) return 'series';
    if (/\b(movie|movies|film|vod|cinema)\b/.test(g)) return 'movie';
    if (/\.(mp4|mkv|avi|mov)(\?|$)/i.test(url || '')) return 'movie';
    return 'live';
  }

  function parseM3U(text, playlistId) {
    var items = [], lines = String(text || '').split(/\r?\n/), pending = null;
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].trim();
      if (!line) continue;
      if (line.indexOf('#EXTINF') === 0) {
        var comma = line.indexOf(',');
        var attrs = parseAttrs(comma >= 0 ? line.slice(0, comma) : line);
        var name = comma >= 0 ? line.slice(comma + 1).trim() : 'Untitled';
        pending = {
          id: playlistId + ':m3u:' + items.length,
          playlistId: playlistId,
          name: name || 'Untitled',
          logo: attrs['tvg-logo'] || '',
          category: attrs['group-title'] || 'Uncategorized',
          epgId: attrs['tvg-id'] || '',
          kind: 'live', url: '', ext: ''
        };
      } else if (line.charAt(0) !== '#') {
        if (!pending) {
          pending = { id: playlistId + ':m3u:' + items.length, playlistId: playlistId,
            name: 'Channel ' + (items.length + 1), logo: '', category: 'Uncategorized',
            epgId: '', kind: 'live', url: '', ext: '' };
        }
        pending.url = line;
        pending.kind = guessKind(pending.category, pending.name, line);
        items.push(pending);
        pending = null;
      }
    }
    return items;
  }

  function xtreamBase(server) {
    var s = trimSlash(server);
    if (!/^https?:\/\//i.test(s)) s = 'http://' + s;
    return s;
  }

  function xtreamApiUrl(server, user, pass, action, extra) {
    var u = xtreamBase(server) + '/player_api.php?username=' + encodeURIComponent(user) +
      '&password=' + encodeURIComponent(pass);
    if (action) u += '&action=' + encodeURIComponent(action);
    if (extra) {
      Object.keys(extra).forEach(function (k) {
        u += '&' + encodeURIComponent(k) + '=' + encodeURIComponent(extra[k]);
      });
    }
    return u;
  }

  // kind: live|movie|series ; ext from container_extension (default ts/mp4)
  function xtreamStreamUrl(server, user, pass, kind, streamId, ext, liveFormat) {
    var folder = kind === 'movie' ? 'movie' : kind === 'series' ? 'series' : 'live';
    var e = ext || (kind === 'live' ? (liveFormat || 'ts') : 'mp4');
    e = String(e).replace(/^\./, '');
    return xtreamBase(server) + '/' + folder + '/' + encodeURIComponent(user) + '/' +
      encodeURIComponent(pass) + '/' + encodeURIComponent(streamId) + '.' + e;
  }

  function decodeB64(s) {
    try {
      if (typeof atob === 'function') return decodeURIComponent(escape(atob(s)));
      return Buffer.from(s, 'base64').toString('utf8');
    } catch (e) { return s || ''; }
  }

  // Continue Watching -----------------------------------------------------
  function cwUpsert(list, entry, now) {
    var out = (list || []).filter(function (e) { return e.itemId !== entry.itemId; });
    if (entry.duration > 0 && entry.position / entry.duration > 0.95) return out; // finished
    if (entry.position < 10) return out; // barely started
    entry.updatedAt = now || Date.now();
    out.unshift(entry);
    return out.slice(0, 60);
  }
  function cwResumePosition(entry) {
    if (!entry) return 0;
    return Math.max(0, (entry.position || 0) - 5);
  }
  function cwProgress(entry) {
    if (!entry || !entry.duration) return 0;
    return Math.min(1, Math.max(0, entry.position / entry.duration));
  }

  // Spatial navigation ----------------------------------------------------
  // rects: [{id,left,top,width,height}] ; dir: left|right|up|down
  function spatialNext(rects, currentId, dir) {
    var cur = null, i;
    for (i = 0; i < rects.length; i++) if (rects[i].id === currentId) cur = rects[i];
    if (!cur) return rects.length ? rects[0].id : null;
    var cx = cur.left + cur.width / 2, cy = cur.top + cur.height / 2;
    var best = null, bestScore = Infinity;
    for (i = 0; i < rects.length; i++) {
      var r = rects[i];
      if (r.id === currentId) continue;
      var rx = r.left + r.width / 2, ry = r.top + r.height / 2;
      var dx = rx - cx, dy = ry - cy, primary, secondary;
      if (dir === 'right') { if (dx <= 4) continue; primary = dx; secondary = Math.abs(dy); }
      else if (dir === 'left') { if (dx >= -4) continue; primary = -dx; secondary = Math.abs(dy); }
      else if (dir === 'down') { if (dy <= 4) continue; primary = dy; secondary = Math.abs(dx); }
      else { if (dy >= -4) continue; primary = -dy; secondary = Math.abs(dx); }
      var score = primary + secondary * 2.5;
      if (score < bestScore) { bestScore = score; best = r.id; }
    }
    return best;
  }

  function formatTime(sec) {
    if (!isFinite(sec) || sec < 0) sec = 0;
    sec = Math.floor(sec);
    var h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    function p(n) { return (n < 10 ? '0' : '') + n; }
    return h > 0 ? h + ':' + p(m) + ':' + p(s) : m + ':' + p(s);
  }

  var api = {
    parseM3U: parseM3U, xtreamBase: xtreamBase, xtreamApiUrl: xtreamApiUrl,
    xtreamStreamUrl: xtreamStreamUrl, decodeB64: decodeB64,
    cwUpsert: cwUpsert, cwResumePosition: cwResumePosition, cwProgress: cwProgress,
    spatialNext: spatialNext, formatTime: formatTime, guessKind: guessKind
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.IhaaCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
