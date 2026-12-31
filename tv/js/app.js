/* IHAA IPTV TV - shared app (Samsung Tizen / LG webOS / browser preview). ES2019. */
(function () {
  'use strict';
  var Core = window.IhaaCore;

  // ---------- storage ----------
  function load(key, fallback) {
    try { var v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; }
    catch (e) { return fallback; }
  }
  function save(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* quota: catalog cache is best-effort */ }
  }

  var state = {
    lang: load('ihaa.lang', 'en'),
    playlists: load('ihaa.playlists', []),
    activePlaylistId: load('ihaa.activePlaylist', null),
    favorites: load('ihaa.favorites', []),
    continueWatching: load('ihaa.continue', []),
    settings: load('ihaa.settings', { buffer: 30, liveFormat: 'ts', userAgent: '' }),
    catalog: { live: [], movie: [], series: [], categories: { live: [], movie: [], series: [] } },
    view: 'home', category: 'All', focusedItem: null, renderLimit: 120,
    searchQuery: '', seriesEpisodes: null, backArmedAt: 0
  };
  function t(k) { return (window.IhaaI18n[state.lang] || window.IhaaI18n.en)[k] || k; }
  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function toast(msg) {
    var el = $('toast'); el.textContent = msg; el.classList.add('show');
    clearTimeout(toast._t); toast._t = setTimeout(function () { el.classList.remove('show'); }, 3200);
  }
  function activePlaylist() {
    for (var i = 0; i < state.playlists.length; i++)
      if (state.playlists[i].id === state.activePlaylistId) return state.playlists[i];
    return state.playlists[0] || null;
  }

  // ---------- remote keys ----------
  function registerTizenKeys() {
    try {
      if (window.tizen && tizen.tvinputdevice) {
        ['MediaPlayPause', 'MediaPlay', 'MediaPause', 'MediaStop', 'MediaRewind',
         'MediaFastForward', 'ChannelUp', 'ChannelDown', 'ColorF0Red', 'ColorF1Green',
         'ColorF2Yellow', 'ColorF3Blue'].forEach(function (k) {
          try { tizen.tvinputdevice.registerKey(k); } catch (e) {}
        });
      }
    } catch (e) {}
  }

  // ---------- catalog loading ----------
  function fetchJson(url) {
    return fetch(url).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    });
  }
  function fetchText(url) {
    return fetch(url).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.text();
    });
  }

  function loadCatalog(playlist) {
    state.catalog = { live: [], movie: [], series: [], categories: { live: [], movie: [], series: [] } };
    if (!playlist) return Promise.resolve();
    if (playlist.type === 'm3u') {
      return fetchText(playlist.url).then(function (text) {
        var items = Core.parseM3U(text, playlist.id);
        items.forEach(function (it) { state.catalog[it.kind].push(it); });
        buildCategories();
      });
    }
    var s = playlist.server, u = playlist.username, p = playlist.password;
    var jobs = [
      ['live', 'get_live_categories', 'get_live_streams'],
      ['movie', 'get_vod_categories', 'get_vod_streams'],
      ['series', 'get_series_categories', 'get_series']
    ];
    return Promise.all(jobs.map(function (job) {
      var kind = job[0];
      return Promise.all([
        fetchJson(Core.xtreamApiUrl(s, u, p, job[1])).catch(function () { return []; }),
        fetchJson(Core.xtreamApiUrl(s, u, p, job[2])).catch(function () { return []; })
      ]).then(function (res) {
        var cats = {}, catList = Array.isArray(res[0]) ? res[0] : [];
        catList.forEach(function (c) { cats[String(c.category_id)] = c.category_name; });
        state.catalog.categories[kind] = catList.map(function (c) { return c.category_name; });
        var rows = Array.isArray(res[1]) ? res[1] : [];
        state.catalog[kind] = rows.map(function (r) {
          var id = r.stream_id != null ? r.stream_id : r.series_id;
          return {
            id: playlist.id + ':' + kind + ':' + id, playlistId: playlist.id, kind: kind,
            streamId: id, name: r.name || 'Untitled',
            logo: r.stream_icon || r.cover || '',
            category: cats[String(r.category_id)] || 'Uncategorized',
            ext: r.container_extension || '', rating: r.rating || '', year: r.year || r.releaseDate || '',
            plot: r.plot || ''
          };
        });
      });
    }));
  }
  function buildCategories() {
    ['live', 'movie', 'series'].forEach(function (kind) {
      var seen = {}, list = [];
      state.catalog[kind].forEach(function (it) {
        if (!seen[it.category]) { seen[it.category] = 1; list.push(it.category); }
      });
      state.catalog.categories[kind] = list;
    });
  }

  function streamUrlFor(item) {
    var pl = activePlaylist();
    if (!pl) return item.url || '';
    if (pl.type === 'm3u') return item.url || '';
    return Core.xtreamStreamUrl(pl.server, pl.username, pl.password, item.kind,
      item.streamId, item.ext, state.settings.liveFormat);
  }

  function loadEpisodes(seriesItem) {
    var pl = activePlaylist();
    if (!pl || pl.type !== 'xtream') return Promise.resolve([]);
    return fetchJson(Core.xtreamApiUrl(pl.server, pl.username, pl.password,
      'get_series_info', { series_id: seriesItem.streamId })).then(function (data) {
      var out = [], eps = (data && data.episodes) || {};
      Object.keys(eps).sort(function (a, b) { return (+a) - (+b); }).forEach(function (season) {
        (eps[season] || []).forEach(function (ep) {
          out.push({
            id: pl.id + ':episode:' + ep.id, playlistId: pl.id, kind: 'series',
            streamId: ep.id, ext: ep.container_extension || 'mp4',
            name: seriesItem.name + ' — S' + season + ' E' + (ep.episode_num || ''),
            logo: seriesItem.logo, category: seriesItem.category, seriesId: seriesItem.id
          });
        });
      });
      return out;
    });
  }

  function loadEpg(item) {
    var pl = activePlaylist();
    if (!pl || pl.type !== 'xtream' || item.kind !== 'live') return Promise.resolve(null);
    return fetchJson(Core.xtreamApiUrl(pl.server, pl.username, pl.password,
      'get_short_epg', { stream_id: item.streamId, limit: 2 })).then(function (data) {
      var list = (data && data.epg_listings) || [];
      if (!list.length) return null;
      return {
        now: Core.decodeB64(list[0].title || ''),
        next: list[1] ? Core.decodeB64(list[1].title || '') : ''
      };
    }).catch(function () { return null; });
  }

  // ---------- rendering ----------
  var NAV = ['home', 'live', 'movies', 'series', 'favorites', 'search', 'playlists', 'settings', 'about'];
  function renderNav() {
    $('nav').innerHTML = NAV.map(function (v) {
      return '<button class="nav-item' + (state.view === v ? ' active' : '') +
        '" data-focus="1" data-nav="' + v + '">' + esc(t(v)) + '</button>';
    }).join('');
    $('sideFoot').textContent = t('free') + ' · v1.1.0';
    Array.prototype.forEach.call(document.querySelectorAll('[data-nav]'), function (el) {
      el.addEventListener('click', function () { setView(el.getAttribute('data-nav')); });
    });
  }

  function cardHtml(item, cw) {
    var sub = item.category || '';
    var progress = '';
    if (cw) {
      sub = Math.round(Core.cwProgress(cw) * 100) + '% ' + t('watched') + ' · ' +
        Core.formatTime(Math.max(0, cw.duration - cw.position)) + ' ' + t('left');
      progress = '<div class="progress"><div style="width:' +
        Math.round(Core.cwProgress(cw) * 100) + '%"></div></div>';
    }
    return '<div class="card' + (item.kind === 'live' ? ' live' : '') + '" data-focus="1" data-item="' +
      esc(item.id) + '">' +
      '<img class="poster" loading="lazy" src="' + esc(item.logo || 'assets/logo.png') +
      '" onerror="this.src=\'assets/logo.png\'">' +
      '<div class="card-name">' + esc(item.name) + '</div>' +
      '<div class="card-sub">' + esc(sub) + '</div>' + progress + '</div>';
  }

  function itemsForView() {
    if (state.view === 'live') return filterCat(state.catalog.live);
    if (state.view === 'movies') return filterCat(state.catalog.movie);
    if (state.view === 'series') return state.seriesEpisodes || filterCat(state.catalog.series);
    if (state.view === 'favorites') {
      var all = state.catalog.live.concat(state.catalog.movie, state.catalog.series);
      return all.filter(function (it) { return state.favorites.indexOf(it.id) >= 0; });
    }
    if (state.view === 'search') {
      var q = state.searchQuery.toLowerCase();
      if (!q) return [];
      return state.catalog.live.concat(state.catalog.movie, state.catalog.series)
        .filter(function (it) { return it.name.toLowerCase().indexOf(q) >= 0; });
    }
    return [];
  }
  function filterCat(list) {
    if (state.category === 'All') return list;
    return list.filter(function (it) { return it.category === state.category; });
  }
  function kindForView() {
    return state.view === 'live' ? 'live' : state.view === 'movies' ? 'movie' :
      state.view === 'series' ? 'series' : null;
  }

  function renderCats() {
    var kind = kindForView();
    if (!kind || state.seriesEpisodes) { $('cats').innerHTML = ''; return; }
    var cats = ['All'].concat(state.catalog.categories[kind] || []);
    $('cats').innerHTML = cats.slice(0, 40).map(function (c) {
      return '<button class="chip' + (state.category === c ? ' active' : '') +
        '" data-focus="1" data-cat="' + esc(c) + '">' + esc(c === 'All' ? t('all') : c) + '</button>';
    }).join('');
    Array.prototype.forEach.call(document.querySelectorAll('[data-cat]'), function (el) {
      el.addEventListener('click', function () {
        state.category = el.getAttribute('data-cat'); state.renderLimit = 120; render();
      });
    });
  }

  function findItem(id) {
    var pools = [state.catalog.live, state.catalog.movie, state.catalog.series,
      state.seriesEpisodes || []];
    for (var p = 0; p < pools.length; p++)
      for (var i = 0; i < pools[p].length; i++)
        if (pools[p][i].id === id) return pools[p][i];
    var cw = state.continueWatching.filter(function (e) { return e.itemId === id; })[0];
    return cw ? cw.item : null;
  }

  function renderRows() {
    var rows = $('rows'), panel = $('panel');
    panel.innerHTML = '';
    if (!activePlaylist() && ['home', 'live', 'movies', 'series', 'favorites', 'search'].indexOf(state.view) >= 0) {
      rows.innerHTML = '<div class="empty">' + esc(t('noPlaylist')) + '</div>' +
        '<button class="btn primary" data-focus="1" id="goAdd">' + esc(t('addPlaylist')) + '</button>';
      $('goAdd').addEventListener('click', function () { setView('playlists'); });
      setHero(null); return;
    }
    if (state.view === 'home') {
      var html = '';
      if (state.continueWatching.length) {
        html += '<div class="row-title">' + esc(t('continueWatching')) + '</div><div class="grid">' +
          state.continueWatching.slice(0, 12).map(function (cw) { return cardHtml(cw.item, cw); }).join('') + '</div>';
      }
      var featured = state.catalog.movie.slice(0, 12).concat(state.catalog.live.slice(0, 6));
      html += '<div class="row-title" style="margin-top:30px">' + esc(t('recentlyAdded')) + '</div>' +
        (featured.length ? '<div class="grid">' + featured.map(function (it) { return cardHtml(it); }).join('') + '</div>'
          : '<div class="empty">' + esc(t('noContent')) + '</div>');
      rows.innerHTML = html;
    } else if (['live', 'movies', 'series', 'favorites', 'search'].indexOf(state.view) >= 0) {
      var items = itemsForView();
      var shown = items.slice(0, state.renderLimit);
      rows.innerHTML = items.length
        ? '<div class="grid">' + shown.map(function (it) { return cardHtml(it); }).join('') + '</div>' +
          (items.length > shown.length
            ? '<button class="btn" data-focus="1" id="moreBtn" style="margin-top:24px">' +
              esc(t('recentlyAdded')) + ' (' + shown.length + '/' + items.length + ')</button>' : '')
        : '<div class="empty">' + esc(t('noContent')) + '</div>';
      var more = $('moreBtn');
      if (more) more.addEventListener('click', function () { state.renderLimit += 120; render(); });
    } else {
      rows.innerHTML = '';
    }
    bindCards();
  }

  function bindCards() {
    Array.prototype.forEach.call(document.querySelectorAll('.card'), function (el) {
      el.addEventListener('click', function () {
        var item = findItem(el.getAttribute('data-item'));
        if (item) activateItem(item);
      });
    });
  }

  function setHero(item) {
    state.focusedItem = item;
    $('heroTitle').textContent = item ? item.name : 'IHAA IPTV';
    $('heroMeta').textContent = item ? [item.category, item.year, item.rating].filter(Boolean).join(' · ') : t('free');
    $('heroImg').src = item && item.logo ? item.logo : 'assets/logo-titled.png';
    $('heroEpg').textContent = '';
    var cw = item && state.continueWatching.filter(function (e) { return e.itemId === item.id; })[0];
    $('heroPlay').textContent = '▶ ' + (cw ? t('resume') : t('play'));
    $('heroFav').textContent = item && state.favorites.indexOf(item.id) >= 0 ? '★ ' + t('favorite') : '☆ ' + t('favorite');
    if (item && item.kind === 'live') {
      loadEpg(item).then(function (epg) {
        if (epg && state.focusedItem === item) {
          $('heroEpg').textContent = t('now') + ': ' + epg.now + (epg.next ? '   ·   ' + t('next') + ': ' + epg.next : '');
          item._epg = epg;
        }
      });
    }
  }

  // ---------- panels ----------
  function renderPanel() {
    var panel = $('panel');
    if (state.view === 'playlists') {
      var list = state.playlists.map(function (pl) {
        return '<div class="row-item" data-focus="1" data-pl="' + esc(pl.id) + '"><div class="grow">' +
          esc(pl.name) + '<div class="sub">' + esc(pl.type === 'xtream' ? pl.server : pl.url) + '</div></div>' +
          (activePlaylist() && activePlaylist().id === pl.id ? '<span>' + esc(t('active')) + '</span>' : '') +
          '<button class="btn" data-focus="1" data-del="' + esc(pl.id) + '">' + esc(t('delete')) + '</button></div>';
      }).join('');
      panel.innerHTML = '<div class="panel-title">' + esc(t('playlists')) + '</div>' + list +
        '<div class="form" style="margin-top:26px">' +
        '<div class="field"><label>' + esc(t('name')) + '</label><input id="plName" data-focus="1"></div>' +
        '<div class="field"><label>' + esc(t('xtream')) + ' / ' + esc(t('m3u')) + '</label>' +
        '<select id="plType" data-focus="1"><option value="xtream">' + esc(t('xtream')) +
        '</option><option value="m3u">' + esc(t('m3u')) + '</option></select></div>' +
        '<div class="field"><label>' + esc(t('server')) + ' / ' + esc(t('playlistUrl')) + '</label><input id="plServer" data-focus="1"></div>' +
        '<div class="field"><label>' + esc(t('username')) + '</label><input id="plUser" data-focus="1"></div>' +
        '<div class="field"><label>' + esc(t('password')) + '</label><input id="plPass" type="password" data-focus="1"></div>' +
        '<div class="form-row"><button class="btn primary" data-focus="1" id="plSave">' + esc(t('save')) + '</button></div></div>';
      $('plSave').addEventListener('click', savePlaylist);
      Array.prototype.forEach.call(panel.querySelectorAll('[data-pl]'), function (el) {
        el.addEventListener('click', function (ev) {
          if (ev.target.getAttribute('data-del')) return;
          state.activePlaylistId = el.getAttribute('data-pl');
          save('ihaa.activePlaylist', state.activePlaylistId);
          toast(t('loading'));
          loadCatalog(activePlaylist()).then(function () { setView('home'); })
            .catch(function () { toast(t('loadFailed')); });
        });
      });
      Array.prototype.forEach.call(panel.querySelectorAll('[data-del]'), function (el) {
        el.addEventListener('click', function () {
          state.playlists = state.playlists.filter(function (p) { return p.id !== el.getAttribute('data-del'); });
          save('ihaa.playlists', state.playlists); render();
        });
      });
    } else if (state.view === 'search') {
      panel.innerHTML = '<div class="form"><div class="field"><label>' + esc(t('search')) +
        '</label><input id="searchInput" data-focus="1" placeholder="' + esc(t('searchHint')) +
        '" value="' + esc(state.searchQuery) + '"></div></div>';
      var input = $('searchInput');
      input.addEventListener('input', function () {
        state.searchQuery = input.value; state.renderLimit = 120; renderRows(); refreshFocusables();
      });
    } else if (state.view === 'settings') {
      panel.innerHTML = '<div class="panel-title">' + esc(t('settings')) + '</div><div class="form">' +
        '<div class="field"><label>' + esc(t('language')) + '</label><select id="setLang" data-focus="1">' +
        '<option value="en"' + (state.lang === 'en' ? ' selected' : '') + '>English</option>' +
        '<option value="ar"' + (state.lang === 'ar' ? ' selected' : '') + '>العربية</option></select></div>' +
        '<div class="field"><label>' + esc(t('buffer')) + '</label><input id="setBuffer" type="number" data-focus="1" value="' + esc(state.settings.buffer) + '"></div>' +
        '<div class="field"><label>' + esc(t('liveFormat')) + '</label><select id="setFmt" data-focus="1">' +
        '<option value="ts"' + (state.settings.liveFormat === 'ts' ? ' selected' : '') + '>TS</option>' +
        '<option value="m3u8"' + (state.settings.liveFormat === 'm3u8' ? ' selected' : '') + '>HLS (m3u8)</option></select></div>' +
        '<div class="field"><label>' + esc(t('userAgent')) + '</label><input id="setUa" data-focus="1" value="' + esc(state.settings.userAgent) + '"></div>' +
        '<div class="form-row"><button class="btn primary" data-focus="1" id="setSave">' + esc(t('save')) + '</button></div></div>';
      $('setSave').addEventListener('click', function () {
        state.lang = $('setLang').value;
        state.settings.buffer = Math.max(5, Math.min(120, +$('setBuffer').value || 30));
        state.settings.liveFormat = $('setFmt').value;
        state.settings.userAgent = $('setUa').value;
        save('ihaa.lang', state.lang); save('ihaa.settings', state.settings);
        applyLang(); render(); toast(t('playlistSaved'));
      });
    } else if (state.view === 'about') {
      panel.innerHTML = '<img class="about-logo" src="assets/logo-titled.png">' +
        '<div class="about-text"><b>IHAA IPTV</b> · ' + esc(t('version')) + ' 1.1.0 · ' + esc(t('free')) + '<br>' +
        esc(t('copyright')) + '<br>' + esc(t('contact')) + ': Islam.Nazeer@outlook.com · +201024903869<br><br>' +
        esc(t('noContentNote')) + '<br><br>' + esc(t('adsNote')) + '</div>';
      setHero(null);
    }
  }

  function savePlaylist() {
    var type = $('plType').value;
    var pl = {
      id: 'pl' + Date.now(), name: $('plName').value.trim() || 'My Playlist', type: type,
      server: $('plServer').value.trim(), url: $('plServer').value.trim(),
      username: $('plUser').value.trim(), password: $('plPass').value
    };
    if (!pl.server || (type === 'xtream' && (!pl.username || !pl.password))) { toast(t('fillFields')); return; }
    state.playlists.push(pl);
    state.activePlaylistId = pl.id;
    save('ihaa.playlists', state.playlists);
    save('ihaa.activePlaylist', state.activePlaylistId);
    toast(t('loading'));
    loadCatalog(pl).then(function () { toast(t('playlistSaved')); setView('home'); })
      .catch(function () { toast(t('loadFailed')); render(); });
  }

  function setView(view) {
    state.view = view; state.category = 'All'; state.renderLimit = 120;
    if (view !== 'series') state.seriesEpisodes = null;
    render();
  }
  function applyLang() {
    document.documentElement.lang = state.lang;
    document.documentElement.dir = state.lang === 'ar' ? 'rtl' : 'ltr';
  }
  function render() {
    renderNav(); renderCats();
    if (['playlists', 'settings', 'about', 'search'].indexOf(state.view) >= 0) {
      $('rows').innerHTML = ''; renderPanel();
      if (state.view === 'search') renderRows();
    } else {
      $('panel').innerHTML = ''; renderRows();
    }
    refreshFocusables();
    if (!document.querySelector('.focused')) focusFirst();
  }

  // ---------- focus / spatial nav ----------
  var focusables = [], focusedEl = null;
  function refreshFocusables() {
    var root = playerOpen ? $('playerView') : $('app');
    focusables = Array.prototype.slice.call(root.querySelectorAll('[data-focus]'))
      .filter(function (el) { return el.offsetParent !== null || el === $('seekBar'); });
    if (focusedEl && focusables.indexOf(focusedEl) < 0) focusedEl = null;
  }
  function setFocus(el) {
    if (!el) return;
    if (focusedEl) focusedEl.classList.remove('focused');
    focusedEl = el; el.classList.add('focused');
    try { el.focus({ preventScroll: true }); } catch (e) { try { el.focus(); } catch (e2) {} }
    var card = el.closest ? el.closest('.card') : null;
    if (card) {
      var item = findItem(card.getAttribute('data-item'));
      if (item && item !== state.focusedItem) setHero(item);
      card.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    } else if (el.scrollIntoView) el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    // windowed grid: grow when focus nears rendered end
    var cards = document.querySelectorAll('.card');
    if (card && cards.length && card === cards[cards.length - 1] &&
        itemsForView().length > state.renderLimit) {
      state.renderLimit += 120; renderRows(); refreshFocusables();
      var again = document.querySelector('[data-item="' + card.getAttribute('data-item') + '"]');
      if (again) setFocus(again);
    }
  }
  function focusFirst() {
    refreshFocusables();
    var target = document.querySelector('.card') || focusables[0];
    if (target) setFocus(target);
  }
  function moveFocus(dir) {
    refreshFocusables();
    if (!focusedEl) { focusFirst(); return; }
    var rects = focusables.map(function (el, i) {
      var r = el.getBoundingClientRect();
      return { id: i, left: r.left, top: r.top, width: r.width, height: r.height };
    });
    var next = Core.spatialNext(rects, focusables.indexOf(focusedEl), dir);
    if (next != null) setFocus(focusables[next]);
  }

  // ---------- playback ----------
  var playerOpen = false, currentItem = null, controlsTimer = null, aspectModes = ['contain', 'cover', 'fill'], aspectIdx = 0;
  var player = new window.IhaaPlayer($('video'), $('avplay'), {
    onBuffering: function (on) { $('buffering').classList.toggle('hidden', !on); },
    onPlaying: function () { $('btnPlay').textContent = '⏸'; $('buffering').classList.add('hidden'); },
    onPaused: function () { $('btnPlay').textContent = '▶'; saveProgress(); },
    onTime: function (tm) {
      $('timePos').textContent = Core.formatTime(tm.position);
      $('timeDur').textContent = tm.duration ? Core.formatTime(tm.duration) : 'LIVE';
      $('seekFill').style.width = tm.duration ? Math.min(100, tm.position / tm.duration * 100) + '%' : '100%';
      if (currentItem && currentItem.kind !== 'live' && Math.floor(tm.position) % 5 === 0) saveProgress(tm);
    },
    onError: function () {
      $('buffering').classList.add('hidden');
      $('playerError').classList.remove('hidden');
      refreshFocusables(); setFocus($('playerRetry'));
    },
    onEnded: function () { saveProgress(); closePlayer(); }
  });

  function saveProgress(tm) {
    if (ads.active) return;
    if (!currentItem || currentItem.kind === 'live') return;
    var pos = tm ? tm.position : player.position;
    var dur = tm ? tm.duration : player.duration;
    if (!dur) return;
    state.continueWatching = Core.cwUpsert(state.continueWatching, {
      itemId: currentItem.id, item: currentItem, position: pos, duration: dur
    });
    save('ihaa.continue', state.continueWatching);
  }

  function activateItem(item) {
    if (item.kind === 'series' && !item.streamId) return;
    if (state.view === 'series' && !state.seriesEpisodes && item.kind === 'series') {
      toast(t('loading'));
      loadEpisodes(item).then(function (eps) {
        if (eps.length) { state.seriesEpisodes = eps; render(); }
        else playItem(item);
      }).catch(function () { playItem(item); });
      return;
    }
    playItem(item);
  }

  // ---------- pre-roll ads (disabled until AdsConfig has a real VAST tag) ----------
  var ads = new window.IhaaAds.AdManager({
    createPlayer: function (cb) { return new window.IhaaPlayer($('video'), $('avplay'), cb); },
    fetchText: fetchText,
    loadHistory: function () { return load('ihaa.ads.history', []); },
    saveHistory: function (h) { save('ihaa.ads.history', h); },
    onUi: function (ui) {
      $('adOverlay').classList.toggle('hidden', !ui.active);
      $('playerControls').style.opacity = ui.active ? '0' : '';
      $('adLabel').textContent = t('ad');
      $('adCountdown').textContent = ui.active && ui.remaining
        ? t('adEndsIn') + ' ' + ui.remaining + 's' : '';
      var skip = $('adSkip');
      skip.classList.toggle('hidden', !(ui.active && (ui.canSkip || ui.skipIn > 0)));
      skip.textContent = ui.canSkip ? t('skipAd') : t('skipIn') + ' ' + ui.skipIn + 's';
      if (ui.canSkip && focusedEl !== skip) { refreshFocusables(); setFocus(skip); }
    }
  });
  $('adSkip').addEventListener('click', function () { ads.skip(); });

  function playItem(item, opts) {
    opts = opts || {};
    // Pre-roll only on a fresh Play tap: never on zap, retry, or resume.
    var cwExisting = state.continueWatching.filter(function (e) { return e.itemId === item.id; })[0];
    var isResume = !!(cwExisting && cwExisting.position > 30 && item.kind !== 'live');
    if (!opts.skipAd && !isResume && ads.eligible()) {
      currentItem = item; playerOpen = true;
      $('playerView').classList.remove('hidden');
      $('playerError').classList.add('hidden');
      $('playerTitle').textContent = item.name;
      player.stop(true); // single TV decoder: content fully stopped before ad
      ads.maybePlayPreroll(function () {
        if (playerOpen && currentItem === item) playItem(item, { skipAd: true });
      });
      return;
    }
    currentItem = item;
    var cw = state.continueWatching.filter(function (e) { return e.itemId === item.id; })[0];
    playerOpen = true;
    $('playerView').classList.remove('hidden');
    $('playerError').classList.add('hidden');
    $('buffering').classList.remove('hidden');
    $('bufferingText').textContent = t('buffering');
    $('playerTitle').textContent = item.name;
    $('playerEpg').textContent = item._epg ? t('now') + ': ' + item._epg.now : '';
    $('btnAudio').textContent = t('audio');
    $('btnSubs').textContent = t('subtitles');
    $('btnAspect').textContent = t('aspect');
    $('playerRetry').textContent = t('retry');
    $('playerClose').textContent = t('backHint');
    showControls();
    player.open(streamUrlFor(item), {
      startAt: cw ? Core.cwResumePosition(cw) : 0,
      buffer: state.settings.buffer, userAgent: state.settings.userAgent
    });
    refreshFocusables(); setFocus($('btnPlay'));
  }

  function closePlayer() {
    if (ads.active) ads.abort();
    saveProgress();
    player.stop();
    playerOpen = false; currentItem = null;
    $('playerView').classList.add('hidden');
    $('trackMenu').classList.add('hidden');
    render();
  }

  function showControls() {
    $('playerControls').style.opacity = '1';
    $('playerTop').style.opacity = '1';
    clearTimeout(controlsTimer);
    controlsTimer = setTimeout(function () {
      if (playerOpen && player.playing) {
        $('playerControls').style.opacity = '0';
        $('playerTop').style.opacity = '0';
      }
    }, 5000);
  }

  function zap(delta) {
    if (!currentItem || currentItem.kind !== 'live') return;
    var list = state.catalog.live;
    var idx = list.indexOf(currentItem);
    if (idx < 0) return;
    var next = list[(idx + delta + list.length) % list.length];
    if (next) playItem(next, { skipAd: true }); // zap: no ad
  }

  function showTrackMenu(kind) {
    var tracks = player.tracks()[kind];
    var menu = $('trackMenu');
    if (!tracks.length) { toast(t('noContent')); return; }
    menu.innerHTML = tracks.map(function (tr) {
      return '<div class="track-item" data-focus="1" data-kind="' + kind + '" data-idx="' + tr.index + '">' +
        esc(tr.label) + '</div>';
    }).join('');
    menu.classList.remove('hidden');
    Array.prototype.forEach.call(menu.querySelectorAll('.track-item'), function (el) {
      el.addEventListener('click', function () {
        player.selectTrack(kind, +el.getAttribute('data-idx'));
        menu.classList.add('hidden'); refreshFocusables(); setFocus($('btnPlay'));
      });
    });
    refreshFocusables();
    setFocus(menu.querySelector('.track-item'));
  }

  $('btnPlay').addEventListener('click', function () { player.toggle(); showControls(); });
  $('btnBack10').addEventListener('click', function () { player.seekBy(-10); showControls(); });
  $('btnFwd10').addEventListener('click', function () { player.seekBy(10); showControls(); });
  $('btnAudio').addEventListener('click', function () { showTrackMenu('audio'); });
  $('btnSubs').addEventListener('click', function () { showTrackMenu('subtitle'); });
  $('btnAspect').addEventListener('click', function () {
    aspectIdx = (aspectIdx + 1) % aspectModes.length;
    player.setAspect(aspectModes[aspectIdx]); toast(aspectModes[aspectIdx]);
  });
  $('playerRetry').addEventListener('click', function () {
    $('playerError').classList.add('hidden');
    if (currentItem) playItem(currentItem, { skipAd: true }); // retry: no ad
  });
  $('playerClose').addEventListener('click', closePlayer);
  $('heroPlay').addEventListener('click', function () { if (state.focusedItem) activateItem(state.focusedItem); });
  $('heroFav').addEventListener('click', function () { toggleFavorite(state.focusedItem); });

  function toggleFavorite(item) {
    if (!item) return;
    var i = state.favorites.indexOf(item.id);
    if (i >= 0) state.favorites.splice(i, 1); else state.favorites.push(item.id);
    save('ihaa.favorites', state.favorites);
    setHero(item); toast(t('favorite'));
  }

  // ---------- keys ----------
  function isBackKey(code) {
    return code === 461 || code === 10009 || code === 27 || code === 8; // webOS, Tizen, Esc, Backspace
  }
  document.addEventListener('keydown', function (e) {
    var code = e.keyCode || e.which;
    var inInput = focusedEl && /INPUT|SELECT|TEXTAREA/.test(focusedEl.tagName);
    if (playerOpen && ads.active) {
      e.preventDefault();
      if (isBackKey(code) || code === 413) closePlayer();
      else if (code === 13) ads.skip();
      else if ((code === 415 || code === 19 || code === 10252) && ads.player) ads.player.toggle();
      return;
    }
    if (playerOpen) {
      showControls();
      if (isBackKey(code)) {
        e.preventDefault();
        if (!$('trackMenu').classList.contains('hidden')) {
          $('trackMenu').classList.add('hidden'); refreshFocusables(); setFocus($('btnPlay'));
        } else closePlayer();
        return;
      }
      if (code === 37) { if (focusedEl === $('seekBar')) player.seekBy(-10); else moveFocus('left'); e.preventDefault(); }
      else if (code === 39) { if (focusedEl === $('seekBar')) player.seekBy(10); else moveFocus('right'); e.preventDefault(); }
      else if (code === 38) { moveFocus('up'); e.preventDefault(); }
      else if (code === 40) { moveFocus('down'); e.preventDefault(); }
      else if (code === 13) { if (focusedEl) focusedEl.click(); e.preventDefault(); }
      else if (code === 415 || code === 19 || code === 10252) { player.toggle(); e.preventDefault(); } // play/pause media
      else if (code === 413) { closePlayer(); e.preventDefault(); } // stop
      else if (code === 412) { player.seekBy(-10); e.preventDefault(); } // rewind
      else if (code === 417) { player.seekBy(10); e.preventDefault(); } // fast-forward
      else if (code === 427) { zap(1); e.preventDefault(); } // channel up
      else if (code === 428) { zap(-1); e.preventDefault(); } // channel down
      return;
    }
    if (isBackKey(code) && !inInput) {
      e.preventDefault();
      if (state.seriesEpisodes) { state.seriesEpisodes = null; render(); return; }
      if (state.view !== 'home') { setView('home'); return; }
      var now = Date.now();
      if (now - state.backArmedAt < 2500) {
        try { if (window.tizen) tizen.application.getCurrentApplication().exit(); } catch (err) {}
        try { if (window.webOS) webOS.platformBack(); } catch (err) {}
      } else { state.backArmedAt = now; toast(t('exitHint')); }
      return;
    }
    if (inInput && [37, 39].indexOf(code) >= 0) return; // let text cursor move
    if (code === 37) { moveFocus(document.documentElement.dir === 'rtl' ? 'right' : 'left'); e.preventDefault(); }
    else if (code === 39) { moveFocus(document.documentElement.dir === 'rtl' ? 'left' : 'right'); e.preventDefault(); }
    else if (code === 38) { moveFocus('up'); e.preventDefault(); }
    else if (code === 40) { moveFocus('down'); e.preventDefault(); }
    else if (code === 13) {
      if (focusedEl && !inInput) { focusedEl.click(); e.preventDefault(); }
      else if (focusedEl && focusedEl.tagName === 'SELECT') { /* native picker */ }
    }
    else if (code === 403 || code === 70) { toggleFavorite(state.focusedItem); } // red key / F
  });

  document.addEventListener('visibilitychange', function () {
    if (!playerOpen) return;
    if (document.hidden) { saveProgress(); player.suspend(); }
    else player.resume();
  });
  window.addEventListener('beforeunload', function () { saveProgress(); });

  // ---------- boot ----------
  registerTizenKeys();
  applyLang();
  render();
  setHero(null);
  var pl = activePlaylist();
  if (pl) {
    toast(t('loading'));
    loadCatalog(pl).then(function () { render(); focusFirst(); })
      .catch(function () { toast(t('loadFailed')); });
  }
})();
