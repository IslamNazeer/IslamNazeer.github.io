/* IHAA IPTV TV - VAST pre-roll ad scaffold (Samsung Tizen / LG webOS / browser).
   DISABLED by default: no ad is requested until AdsConfig.enabled=true AND a real
   VAST tag URL from an ad partner (or a direct sponsor) is pasted below.
   Fail-open everywhere: any ad error/timeout/no-fill starts content instantly.
   Caps match the Android model: max 1 pre-roll per session, max 3 per day,
   at least 2 hours apart. Channel zapping / resume / retry never trigger ads
   (enforced by the caller in app.js). ES2019, no dependencies. */
(function (global) {
  'use strict';

  var AdsConfig = {
    enabled: false, // <-- flip to true only after an ad partner gives you a tag
    // Paste the VAST tag URL from your ad partner / GAM / sponsor here.
    // Supported placeholders in the URL: {ifa} {lmt} {ifa_type} {cb} {app_id}
    // If placeholders are absent, ifa/lmt/ifa_type/cb are appended automatically.
    vastTagUrl: 'https://REPLACE-WITH-YOUR-VAST-TAG.example/vast?app_id=com.ihaa.iptv',
    appId: 'com.ihaa.iptv',
    maxPerSession: 1,
    maxPerDay: 3,
    minIntervalMs: 2 * 60 * 60 * 1000, // 2 hours
    timeoutMs: 8000,                   // total budget: tag fetch + wrappers
    maxWrapperDepth: 5,
    maxAdSeconds: 120                  // watchdog: never trap the viewer
  };

  // ---------- frequency caps (pure, unit-tested) ----------
  function startOfDay(now) { var d = new Date(now); d.setHours(0, 0, 0, 0); return d.getTime(); }

  // history: array of epoch-ms when a pre-roll actually started.
  function capsAllow(history, sessionCount, now, cfg) {
    cfg = cfg || AdsConfig;
    if (!cfg.enabled) return { ok: false, reason: 'disabled' };
    if (!cfg.vastTagUrl || cfg.vastTagUrl.indexOf('REPLACE') >= 0)
      return { ok: false, reason: 'no-tag' };
    if (sessionCount >= cfg.maxPerSession) return { ok: false, reason: 'session-cap' };
    var today = (history || []).filter(function (ts) { return ts >= startOfDay(now); });
    if (today.length >= cfg.maxPerDay) return { ok: false, reason: 'day-cap' };
    var last = today.length ? Math.max.apply(null, today) : 0;
    if (last && now - last < cfg.minIntervalMs) return { ok: false, reason: 'interval' };
    return { ok: true, reason: 'ok' };
  }

  function pruneHistory(history, now) {
    var cutoff = startOfDay(now);
    return (history || []).filter(function (ts) { return ts >= cutoff; }).slice(-20);
  }

  // ---------- Samsung TIFA / Limit Ad Tracking (guarded) ----------
  // Requires config.xml privileges:
  //   http://developer.samsung.com/privilege/adinfo
  //   http://developer.samsung.com/privilege/productinfo
  function deviceAdInfo() {
    var out = { ifa: '', lmt: 1, ifaType: '' };
    try {
      var adinfo = global.webapis && global.webapis.adinfo;
      if (adinfo && adinfo.getTIFA) {
        out.lmt = (adinfo.isLATEnabled && adinfo.isLATEnabled()) ? 1 : 0;
        // Respect Limit Ad Tracking: when LAT is on, do not send the identifier
        // at all; lmt=1 tells the partner to serve only non-personalized ads.
        if (!out.lmt) { out.ifa = String(adinfo.getTIFA() || ''); out.ifaType = 'tifa'; }
      }
    } catch (e) { /* API absent / privilege missing: send no identifier */ }
    return out;
  }

  function buildTagUrl(template, info, now) {
    info = info || deviceAdInfo();
    var cb = String(now || Date.now());
    var url = String(template || '')
      .replace(/\{ifa\}/g, encodeURIComponent(info.ifa || ''))
      .replace(/\{lmt\}/g, String(info.lmt == null ? 1 : info.lmt))
      .replace(/\{ifa_type\}/g, encodeURIComponent(info.ifaType || ''))
      .replace(/\{app_id\}/g, encodeURIComponent(AdsConfig.appId))
      .replace(/\{cb\}/g, cb);
    if (url.indexOf('{') < 0 && !/[?&](ifa|lmt)=/.test(url)) {
      var sep = url.indexOf('?') >= 0 ? '&' : '?';
      url += sep + 'ifa=' + encodeURIComponent(info.ifa || '') +
        '&ifa_type=' + encodeURIComponent(info.ifaType || '') +
        '&lmt=' + (info.lmt == null ? 1 : info.lmt) + '&cb=' + cb;
    }
    return url;
  }

  // ---------- VAST 2/3/4 parsing (regex-based: works in Node tests + old TVs) ----------
  function cdataOrText(s) {
    if (!s) return '';
    var m = /<!\[CDATA\[([\s\S]*?)\]\]>/.exec(s);
    var v = m ? m[1] : s;
    return v.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
            .replace(/&quot;/g, '"').replace(/&#39;/g, "'").trim();
  }
  function tagText(xml, tag) {
    var m = new RegExp('<' + tag + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + tag + '>', 'i').exec(xml);
    return m ? cdataOrText(m[1]) : '';
  }
  function allTagText(xml, tag) {
    var out = [], re = new RegExp('<' + tag + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + tag + '>', 'gi'), m;
    while ((m = re.exec(xml)) !== null) { var v = cdataOrText(m[1]); if (v) out.push(v); }
    return out;
  }
  function attr(tagAttrs, name) {
    var m = new RegExp(name + '\\s*=\\s*"([^"]*)"', 'i').exec(tagAttrs || '');
    return m ? m[1] : '';
  }

  function parseDuration(s) {
    if (!s) return 0;
    s = String(s).trim();
    var m = /^(\d+):(\d{1,2}):(\d{1,2})(?:\.(\d+))?$/.exec(s);
    if (m) return (+m[1]) * 3600 + (+m[2]) * 60 + (+m[3]) + (m[4] ? parseFloat('0.' + m[4]) : 0);
    var n = parseFloat(s);
    return isFinite(n) ? n : 0;
  }

  // skipoffset: "00:00:05" | "5" (seconds) | "25%" of duration. -1 = not skippable.
  function parseSkipOffset(s, duration) {
    if (s == null || s === '') return -1;
    s = String(s).trim();
    if (/%$/.test(s)) {
      var pct = parseFloat(s);
      return (isFinite(pct) && duration > 0) ? duration * pct / 100 : -1;
    }
    if (s.indexOf(':') >= 0) return parseDuration(s);
    var n = parseFloat(s);
    return isFinite(n) ? n : -1;
  }

  function parseVast(xml) {
    if (!xml || typeof xml !== 'string' || xml.indexOf('<VAST') < 0)
      return { type: 'empty', errorUrls: [] };
    var errorUrls = allTagText(xml, 'Error');
    var wrapperTag = tagText(xml, 'VASTAdTagURI');
    var isWrapper = /<Wrapper[\s>]/i.test(xml) && !!wrapperTag;
    var impressions = allTagText(xml, 'Impression');
    if (isWrapper) {
      return { type: 'wrapper', tagUrl: wrapperTag, impressions: impressions,
               errorUrls: errorUrls, tracking: parseTracking(xml) };
    }
    var duration = parseDuration(tagText(xml, 'Duration'));
    var linearMatch = /<Linear([^>]*)>/i.exec(xml);
    var skipOffset = parseSkipOffset(linearMatch ? attr(linearMatch[1], 'skipoffset') : '', duration);
    var media = [], re = /<MediaFile([^>]*)>([\s\S]*?)<\/MediaFile>/gi, m;
    while ((m = re.exec(xml)) !== null) {
      var url = cdataOrText(m[2]);
      if (!url) continue;
      media.push({
        url: url,
        type: attr(m[1], 'type').toLowerCase(),
        delivery: attr(m[1], 'delivery').toLowerCase(),
        width: parseInt(attr(m[1], 'width'), 10) || 0,
        height: parseInt(attr(m[1], 'height'), 10) || 0,
        bitrate: parseInt(attr(m[1], 'bitrate'), 10) || 0
      });
    }
    if (!media.length) return { type: 'empty', errorUrls: errorUrls, impressions: impressions };
    return {
      type: 'inline',
      title: tagText(xml, 'AdTitle'),
      duration: duration,
      skipOffset: skipOffset,
      media: media,
      impressions: impressions,
      errorUrls: errorUrls,
      tracking: parseTracking(xml),
      clickThrough: tagText(xml, 'ClickThrough')
    };
  }

  function parseTracking(xml) {
    var out = {}, re = /<Tracking\s+event="([^"]+)"[^>]*>([\s\S]*?)<\/Tracking>/gi, m;
    while ((m = re.exec(xml)) !== null) {
      var ev = m[1].toLowerCase(), url = cdataOrText(m[2]);
      if (!url) continue;
      (out[ev] = out[ev] || []).push(url);
    }
    return out;
  }

  // Prefer progressive MP4 up to 1080p (AVPlay + HTML5 both handle it),
  // then HLS, then anything. Highest sensible bitrate wins.
  function selectMedia(media) {
    if (!media || !media.length) return null;
    function score(f) {
      var s = 0;
      if (/mp4/.test(f.type) || /\.mp4(\?|$)/i.test(f.url)) s += 100;
      else if (/mpegurl|m3u8/.test(f.type) || /\.m3u8(\?|$)/i.test(f.url)) s += 60;
      if (f.height > 0 && f.height <= 1080) s += 20;
      if (f.height > 1080) s -= 30; // avoid 4K creatives on basic TVs
      s += Math.min(f.bitrate || 0, 8000) / 1000;
      return s;
    }
    return media.slice().sort(function (a, b) { return score(b) - score(a); })[0];
  }

  // Quartile events due at a given progress fraction (0..1).
  function quartilesDue(fraction, fired) {
    var due = [];
    [['start', 0], ['firstquartile', 0.25], ['midpoint', 0.5],
     ['thirdquartile', 0.75], ['complete', 1]].forEach(function (pair) {
      if (fraction >= pair[1] && !(fired && fired[pair[0]])) due.push(pair[0]);
    });
    return due;
  }

  function fireBeacons(urls, errorCode) {
    (urls || []).forEach(function (u) {
      try {
        var url = u.replace(/\[CACHEBUSTING\]/gi, String(Math.floor(Math.random() * 1e9)))
                   .replace(/\[TIMESTAMP\]/gi, new Date().toISOString())
                   .replace(/\[ERRORCODE\]/gi, String(errorCode || 900));
        if (typeof Image !== 'undefined') { var img = new Image(); img.src = url; }
      } catch (e) {}
    });
  }

  // Resolve wrappers (max depth) with an injected fetchText(url)->Promise<string>.
  // Accumulates wrapper impression/tracking/error beacons into the final ad.
  function resolveVast(tagUrl, fetchText, maxDepth) {
    var depth = 0, extra = { impressions: [], errorUrls: [], tracking: {} };
    function merge(ad) {
      extra.impressions = extra.impressions.concat(ad.impressions || []);
      extra.errorUrls = extra.errorUrls.concat(ad.errorUrls || []);
      Object.keys(ad.tracking || {}).forEach(function (ev) {
        extra.tracking[ev] = (extra.tracking[ev] || []).concat(ad.tracking[ev]);
      });
    }
    function step(url) {
      return fetchText(url).then(function (xml) {
        var ad = parseVast(xml);
        if (ad.type === 'wrapper') {
          if (depth >= (maxDepth == null ? AdsConfig.maxWrapperDepth : maxDepth))
            throw new Error('wrapper-depth');
          depth++; merge(ad);
          return step(ad.tagUrl);
        }
        if (ad.type !== 'inline') throw new Error('no-ad');
        merge(ad);
        ad.impressions = extra.impressions;
        ad.errorUrls = extra.errorUrls;
        ad.tracking = extra.tracking;
        return ad;
      });
    }
    return step(tagUrl);
  }

  // ---------- Ad manager (browser/TV only; uses its own Player instance on the
  // same video/AVPlay elements, so the single TV decoder is never shared) ----------
  function AdManager(opts) {
    this.cfg = opts.config || AdsConfig;
    this.createPlayer = opts.createPlayer;   // (callbacks) -> IhaaPlayer
    this.fetchText = opts.fetchText;
    this.loadHistory = opts.loadHistory;     // () -> [timestamps]
    this.saveHistory = opts.saveHistory;     // ([timestamps]) -> void
    this.onUi = opts.onUi || function () {}; // ({active, remaining, canSkip, skipIn})
    this.sessionCount = 0;
    this.active = false;
    this.player = null;
    this._done = null;
    this._fired = {};
    this._ad = null;
    this._watchdog = null;
  }

  AdManager.prototype.eligible = function () {
    return capsAllow(this.loadHistory(), this.sessionCount, Date.now(), this.cfg).ok;
  };

  // done(shown) is always called exactly once; content must start regardless.
  AdManager.prototype.maybePlayPreroll = function (done) {
    var self = this;
    if (this.active || !this.eligible()) { done(false); return; }
    var finished = false;
    function finish(shown) { if (!finished) { finished = true; done(shown); } }
    var timer = setTimeout(function () { finish(false); }, this.cfg.timeoutMs);
    var tagUrl = buildTagUrl(this.cfg.vastTagUrl);
    resolveVast(tagUrl, this.fetchText, this.cfg.maxWrapperDepth)
      .then(function (ad) {
        clearTimeout(timer);
        if (finished) return;
        var media = selectMedia(ad.media);
        if (!media) { fireBeacons(ad.errorUrls, 403); finish(false); return; }
        self._playAd(ad, media, finish);
      })
      .catch(function () { clearTimeout(timer); finish(false); });
  };

  AdManager.prototype._playAd = function (ad, media, finish) {
    var self = this;
    this.active = true;
    this._ad = ad;
    this._fired = {};
    this._done = finish;
    this._startedAt = Date.now();
    var duration = ad.duration || 0;
    this.player = this.createPlayer({
      onPlaying: function () {
        if (!self._impressionFired) {
          self._impressionFired = true;
          self.sessionCount++;
          var hist = pruneHistory(self.loadHistory(), Date.now());
          hist.push(Date.now());
          self.saveHistory(hist);
          fireBeacons(ad.impressions);
        }
        self._ui();
      },
      onTime: function (tm) {
        var dur = tm.duration || duration;
        if (dur > 0) {
          quartilesDue(Math.min(1, tm.position / dur), self._fired).forEach(function (ev) {
            self._fired[ev] = true;
            if (ev !== 'complete') fireBeacons((ad.tracking || {})[ev]);
          });
        }
        self._position = tm.position; self._duration = dur;
        self._ui();
      },
      onEnded: function () { self._complete(); },
      onError: function () {
        fireBeacons(ad.errorUrls, 405);
        self._finish(true);
      }
    });
    this._impressionFired = false;
    this._position = 0; this._duration = duration;
    this._ui();
    this.player.open(media.url, {});
    var cap = Math.min(this.cfg.maxAdSeconds, (duration || 60) + 20);
    this._watchdog = setTimeout(function () { self._complete(); }, cap * 1000);
  };

  AdManager.prototype._ui = function () {
    var dur = this._duration || 0, pos = this._position || 0;
    var skipAt = this._ad ? this._ad.skipOffset : -1;
    this.onUi({
      active: this.active,
      remaining: dur ? Math.max(0, Math.ceil(dur - pos)) : 0,
      canSkip: skipAt >= 0 && pos >= skipAt,
      skipIn: skipAt >= 0 ? Math.max(0, Math.ceil(skipAt - pos)) : -1
    });
  };

  AdManager.prototype.skip = function () {
    if (!this.active || !this._ad) return false;
    var skipAt = this._ad.skipOffset;
    if (skipAt < 0 || (this._position || 0) < skipAt) return false;
    fireBeacons((this._ad.tracking || {}).skip);
    this._finish(true);
    return true;
  };

  // Viewer pressed Back during the ad: stop everything (caller closes player).
  AdManager.prototype.abort = function () {
    if (!this.active) return;
    fireBeacons((this._ad.tracking || {}).close);
    this._finish(false, true);
  };

  AdManager.prototype._complete = function () {
    if (!this.active) return;
    if (!this._fired.complete) {
      this._fired.complete = true;
      fireBeacons((this._ad.tracking || {}).complete);
    }
    this._finish(true);
  };

  AdManager.prototype._finish = function (shown, aborted) {
    if (!this.active) return;
    this.active = false;
    if (this._watchdog) { clearTimeout(this._watchdog); this._watchdog = null; }
    try { if (this.player) this.player.stop(true); } catch (e) {}
    this.player = null; this._ad = null;
    this.onUi({ active: false, remaining: 0, canSkip: false, skipIn: -1 });
    var done = this._done; this._done = null;
    if (done && !aborted) done(shown);
  };

  var api = {
    AdsConfig: AdsConfig, capsAllow: capsAllow, pruneHistory: pruneHistory,
    deviceAdInfo: deviceAdInfo, buildTagUrl: buildTagUrl,
    parseVast: parseVast, parseDuration: parseDuration, parseSkipOffset: parseSkipOffset,
    selectMedia: selectMedia, quartilesDue: quartilesDue,
    resolveVast: resolveVast, fireBeacons: fireBeacons, AdManager: AdManager
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.IhaaAds = api;
})(typeof window !== 'undefined' ? window : globalThis);
