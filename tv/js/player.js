/* IHAA IPTV TV - player abstraction: Samsung AVPlay / LG+web HTML5+HLS.js */
(function (g) {
  'use strict';

  function isTizen() { return typeof g.webapis !== 'undefined' && g.webapis && g.webapis.avplay; }
  function isWebOS() { return typeof g.webOS !== 'undefined' || /web0s|webos/i.test(navigator.userAgent); }

  function Player(videoEl, avplayEl, callbacks) {
    this.video = videoEl; this.avplayEl = avplayEl; this.cb = callbacks || {};
    this.mode = isTizen() ? 'avplay' : 'html5';
    this.hls = null; this.playing = false; this.duration = 0; this.position = 0;
    this._timer = null;
  }

  Player.prototype._emit = function (name, arg) {
    if (this.cb[name]) { try { this.cb[name](arg); } catch (e) {} }
  };

  Player.prototype.open = function (url, opts) {
    opts = opts || {};
    this.stop(true);
    this.url = url; this.startAt = opts.startAt || 0;
    if (this.mode === 'avplay') this._openAvplay(url, opts);
    else this._openHtml5(url, opts);
    var self = this;
    this._timer = setInterval(function () { self._tick(); }, 500);
  };

  Player.prototype._openAvplay = function (url, opts) {
    var self = this, av = g.webapis.avplay;
    this.video.style.display = 'none';
    this.avplayEl.style.display = 'block';
    try {
      av.open(url);
      av.setDisplayRect(0, 0, 1920, 1080);
      if (opts.userAgent && av.setStreamingProperty) {
        try { av.setStreamingProperty('USER_AGENT', opts.userAgent); } catch (e) {}
      }
      av.setListener({
        onbufferingstart: function () { self._emit('onBuffering', true); },
        onbufferingcomplete: function () { self._emit('onBuffering', false); },
        oncurrentplaytime: function (ms) { self.position = ms / 1000; },
        onevent: function () {},
        onerror: function (e) { self._emit('onError', String(e)); },
        onsubtitlechange: function () {},
        onstreamcompleted: function () { self._emit('onEnded'); }
      });
      av.prepareAsync(function () {
        try { self.duration = av.getDuration() / 1000; } catch (e) { self.duration = 0; }
        if (self.startAt > 0) { try { av.seekTo(self.startAt * 1000); } catch (e) {} }
        av.play(); self.playing = true; self._emit('onPlaying');
      }, function (e) { self._emit('onError', String(e)); });
    } catch (e) { this._emit('onError', String(e)); }
  };

  Player.prototype._openHtml5 = function (url, opts) {
    var self = this, v = this.video;
    this.avplayEl.style.display = 'none';
    v.style.display = 'block';
    var isHls = /\.m3u8(\?|$)/i.test(url);
    var nativeHls = v.canPlayType('application/vnd.apple.mpegurl') !== '';
    var start = function () {
      if (self.startAt > 0) { try { v.currentTime = self.startAt; } catch (e) {} }
      var p = v.play(); if (p && p.catch) p.catch(function () {});
    };
    if (isHls && !nativeHls && typeof g.Hls !== 'undefined' && g.Hls.isSupported()) {
      this.hls = new g.Hls({ maxBufferLength: opts.buffer || 30, enableWorker: true });
      this.hls.loadSource(url); this.hls.attachMedia(v);
      this.hls.on(g.Hls.Events.MANIFEST_PARSED, start);
      this.hls.on(g.Hls.Events.ERROR, function (ev, data) {
        if (data && data.fatal) self._emit('onError', data.type || 'hls');
      });
    } else {
      v.src = url;
      v.addEventListener('loadedmetadata', start, { once: true });
    }
    v.onplaying = function () { self.playing = true; self._emit('onBuffering', false); self._emit('onPlaying'); };
    v.onwaiting = function () { self._emit('onBuffering', true); };
    v.onpause = function () { self.playing = false; self._emit('onPaused'); };
    v.onended = function () { self._emit('onEnded'); };
    v.onerror = function () { self._emit('onError', 'video'); };
    v.ondurationchange = function () { self.duration = isFinite(v.duration) ? v.duration : 0; };
  };

  Player.prototype._tick = function () {
    if (this.mode === 'html5') {
      this.position = this.video.currentTime || 0;
      if (isFinite(this.video.duration)) this.duration = this.video.duration;
    }
    this._emit('onTime', { position: this.position, duration: this.duration });
  };

  Player.prototype.toggle = function () {
    if (this.mode === 'avplay') {
      var av = g.webapis.avplay;
      try {
        if (this.playing) { av.pause(); this.playing = false; this._emit('onPaused'); }
        else { av.play(); this.playing = true; this._emit('onPlaying'); }
      } catch (e) {}
    } else if (this.video.paused) this.video.play(); else this.video.pause();
  };

  Player.prototype.seekBy = function (sec) {
    var target = Math.max(0, this.position + sec);
    if (this.mode === 'avplay') {
      try { g.webapis.avplay.seekTo(target * 1000); } catch (e) {}
    } else { try { this.video.currentTime = target; } catch (e) {} }
    this.position = target;
  };

  Player.prototype.seekTo = function (sec) {
    if (this.mode === 'avplay') { try { g.webapis.avplay.seekTo(sec * 1000); } catch (e) {} }
    else { try { this.video.currentTime = sec; } catch (e) {} }
    this.position = sec;
  };

  Player.prototype.tracks = function () {
    var out = { audio: [], subtitle: [] };
    try {
      if (this.mode === 'avplay') {
        var all = g.webapis.avplay.getTotalTrackInfo() || [];
        all.forEach(function (t, i) {
          var entry = { index: t.index != null ? t.index : i, label: (t.extra_info || t.type || ('Track ' + i)) };
          if (/AUDIO/i.test(t.type)) out.audio.push(entry);
          if (/TEXT|SUBTITLE/i.test(t.type)) out.subtitle.push(entry);
        });
      } else {
        var v = this.video, i;
        if (v.audioTracks) for (i = 0; i < v.audioTracks.length; i++)
          out.audio.push({ index: i, label: v.audioTracks[i].label || v.audioTracks[i].language || ('Audio ' + (i + 1)) });
        if (v.textTracks) for (i = 0; i < v.textTracks.length; i++)
          out.subtitle.push({ index: i, label: v.textTracks[i].label || v.textTracks[i].language || ('Sub ' + (i + 1)) });
      }
    } catch (e) {}
    return out;
  };

  Player.prototype.selectTrack = function (kind, index) {
    try {
      if (this.mode === 'avplay') {
        g.webapis.avplay.setSelectTrack(kind === 'audio' ? 'AUDIO' : 'TEXT', index);
      } else if (kind === 'audio' && this.video.audioTracks) {
        for (var i = 0; i < this.video.audioTracks.length; i++)
          this.video.audioTracks[i].enabled = (i === index);
      } else if (this.video.textTracks) {
        for (var j = 0; j < this.video.textTracks.length; j++)
          this.video.textTracks[j].mode = (j === index) ? 'showing' : 'disabled';
      }
    } catch (e) {}
  };

  Player.prototype.setAspect = function (mode) {
    // contain | cover | fill (HTML5); AVPlay display method where available
    if (this.mode === 'avplay') {
      try {
        var m = mode === 'cover' ? 'PLAYER_DISPLAY_MODE_FULL_SCREEN' : 'PLAYER_DISPLAY_MODE_LETTER_BOX';
        g.webapis.avplay.setDisplayMethod(m);
      } catch (e) {}
    } else {
      this.video.style.objectFit = mode === 'fill' ? 'fill' : mode;
    }
  };

  Player.prototype.suspend = function () {
    try {
      if (this.mode === 'avplay' && g.webapis.avplay.suspend) g.webapis.avplay.suspend();
      else if (!this.video.paused) this.video.pause();
    } catch (e) {}
  };
  Player.prototype.resume = function () {
    try {
      if (this.mode === 'avplay' && g.webapis.avplay.restore) g.webapis.avplay.restore();
    } catch (e) {}
  };

  Player.prototype.stop = function (silent) {
    if (this._timer) { clearInterval(this._timer); this._timer = null; }
    try {
      if (this.mode === 'avplay') { g.webapis.avplay.stop(); g.webapis.avplay.close(); }
    } catch (e) {}
    try {
      if (this.hls) { this.hls.destroy(); this.hls = null; }
      this.video.pause(); this.video.removeAttribute('src'); this.video.load();
    } catch (e) {}
    this.playing = false;
    if (!silent) this._emit('onStopped');
  };

  g.IhaaPlayer = Player;
  g.IhaaPlatform = { isTizen: isTizen, isWebOS: isWebOS };
})(window);
