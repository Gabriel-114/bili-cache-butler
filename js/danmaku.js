/*!
 * 弹幕引擎：解析 danmaku.xml + Canvas 滚动渲染
 */
(function (g) {
  'use strict';

  function decodeEntities(s) {
    return s
      .replace(/&#x([0-9a-fA-F]+);/g, function (_, h) { return String.fromCodePoint(parseInt(h, 16)); })
      .replace(/&#(\d+);/g, function (_, d) { return String.fromCodePoint(parseInt(d, 10)); })
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&amp;/g, '&');
  }

  /**
   * 解析 B 站 danmaku.xml
   * <d p="时间,模式,字号,颜色,时间戳,池,用户,弹幕id">内容</d>
   */
  /** 单条 <d> 转成渲染对象；不合格返回 null */
  function toEntry(m) {
    var p = m[1].split(',');
    var t = parseFloat(p[0]);
    if (!isFinite(t) || t < 0) return null;
    var mode = parseInt(p[1], 10) || 1;
    if (mode === 7 || mode === 8 || mode === 9) return null;   // 高级/代码弹幕
    var size = parseInt(p[2], 10) || 25;
    var color = parseInt(p[3], 10);
    if (!isFinite(color)) color = 0xffffff;
    var text = decodeEntities(m[2]).replace(/\s+/g, ' ').trim();
    if (!text) return null;
    if (text.length > 110) text = text.slice(0, 110) + '…';
    return {
      t: t, mode: mode, size: size,
      color: '#' + ('000000' + (color >>> 0).toString(16)).slice(-6),
      text: text
    };
  }

  var RE = /<d\b[^>]*\bp="([^"]*)"[^>]*>([\s\S]*?)<\/d>/g;
  var MAX_ITEMS = 30000;      // 十万条的弹幕文件也不该整份驻留

  /**
   * 同步解析（小文件、测试用）。
   */
  function parse(xml) {
    var out = [];
    if (!xml) return out;
    RE.lastIndex = 0;
    var m;
    while ((m = RE.exec(xml)) !== null && out.length < MAX_ITEMS) {
      var e = toEntry(m);
      if (e) out.push(e);
    }
    out.sort(function (a, b) { return a.t - b.t; });
    return out;
  }

  /**
   * 分片异步解析：热门视频的 danmaku.xml 能有 5–10MB，
   * 整份正则遍历会把主线程卡住一两秒。这里每片处理约 1500 条就让出线程，
   * 期间界面和视频继续跑。达到上限就停（后面的弹幕本来也排在很后面）。
   */
  function parseAsync(xml, onProgress) {
    return new Promise(function (resolve) {
      var out = [];
      if (!xml) { resolve(out); return; }
      RE.lastIndex = 0;
      var total = 0;
      var CHUNK = 1500;

      function step() {
        var n = 0;
        while (n < CHUNK) {
          var m = RE.exec(xml);
          if (!m) { done(); return; }
          var e = toEntry(m);
          if (e) out.push(e);
          n++;
          total++;
          if (out.length >= MAX_ITEMS) { done(); return; }
        }
        if (onProgress) onProgress(out.length);
        setTimeout(step, 0);      // 让出主线程，视频和交互不被拖住
      }

      var finished = false;
      function done() {
        if (finished) return;
        finished = true;
        out.sort(function (a, b) { return a.t - b.t; });
        resolve(out);
      }

      step();
    });
  }

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function lowerBound(list, t) {
    var lo = 0, hi = list.length;
    while (lo < hi) {
      var mid = (lo + hi) >> 1;
      if (list[mid].t < t) lo = mid + 1; else hi = mid;
    }
    return lo;
  }

  function Layer(canvas) {
    this.cv = canvas;
    this.ctx = canvas.getContext('2d');
    this.list = [];
    this.active = [];
    this.idx = 0;
    this.enabled = true;
    this.opacity = 0.92;
    this.area = 1;          // 弹幕覆盖屏幕的高度比例（1/4~1）
    this.scale = 1;         // 字号缩放
    this.DUR = 8;
    this.W = 0;
    this.H = 0;
    this.dpr = 1;
    this.laneUntil = [];
    this.topUntil = [];
    this.botUntil = [];
    this.last = -1;
    this.video = null;
    this._frameBound = this._frame.bind(this);
    this._raf = 0;
    this._running = false;
  }

  Layer.prototype.attach = function (video) {
    this.video = video;
    this.resize();
    this.start();
  };

  Layer.prototype.setList = function (list) {
    this.list = list || [];
    this.reset(this.video ? this.video.currentTime : 0);
  };

  Layer.prototype.resize = function () {
    var rect = this.cv.getBoundingClientRect();
    var dpr = Math.min(2.5, g.devicePixelRatio || 1);
    var w = Math.max(1, Math.round(rect.width));
    var h = Math.max(1, Math.round(rect.height));
    if (w === this.W && h === this.H && dpr === this.dpr) return;
    this.W = w; this.H = h; this.dpr = dpr;
    this.cv.width = Math.round(w * dpr);
    this.cv.height = Math.round(h * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this._layout();
    this.reset(this.video ? this.video.currentTime : 0);
  };

  Layer.prototype._layout = function () {
    var h = this.H || 400;
    var k = Math.min(2.1, Math.max(0.78, h / 360));
    this.fs = Math.max(11, Math.round(25 * k * (this.scale || 1)));
    this.lh = Math.round(this.fs * 1.42);
    // 只占用顶部 area 比例的高度，避免弹幕糊满全屏
    var usable = Math.max(this.lh, h * (this.area || 1) - 12);
    var rows = Math.max(1, Math.floor(usable / this.lh));
    this.laneUntil = new Array(rows).fill(-1);
    this.topUntil = new Array(Math.max(1, Math.floor(rows / 2))).fill(-1);
    this.botUntil = new Array(Math.max(1, Math.floor(rows / 2))).fill(-1);
  };

  Layer.prototype.reset = function (t) {
    this.active = [];
    this.idx = lowerBound(this.list, Math.max(0, t));
    if (this.laneUntil.length) {
      this.laneUntil.fill(-1);
      this.topUntil.fill(-1);
      this.botUntil.fill(-1);
    }
    this.last = t;
    if (this.ctx && this.W) this.ctx.clearRect(0, 0, this.W, this.H);
  };

  /** 设置弹幕覆盖区域：0.25 / 0.5 / 0.75 / 1 */
  Layer.prototype.setArea = function (a) {
    a = Math.max(0.25, Math.min(1, Number(a) || 1));
    if (a === this.area) return;
    this.area = a;
    this._layout();
    this.reset(this.video ? this.video.currentTime : 0);
  };

  Layer.prototype.setOpacity = function (o) {
    this.opacity = Math.max(0.2, Math.min(1, Number(o) || 0.92));
  };

  /** 字号缩放：0.8~1.4 */
  Layer.prototype.setScale = function (sc) {
    sc = Math.max(0.8, Math.min(1.4, Number(sc) || 1));
    if (sc === this.scale) return;
    this.scale = sc;
    this._layout();
    this.reset(this.video ? this.video.currentTime : 0);
  };

  Layer.prototype.setEnabled = function (on) {
    this.enabled = !!on;
    if (!on && this.ctx) this.ctx.clearRect(0, 0, this.W, this.H);
  };

  Layer.prototype.start = function () {
    if (this._running) return;
    this._running = true;
    this.last = this.video ? this.video.currentTime : 0;
    this._raf = requestAnimationFrame(this._frameBound);
  };

  Layer.prototype.stop = function () {
    this._running = false;
    if (this._raf) cancelAnimationFrame(this._raf);
    this._raf = 0;
  };

  Layer.prototype._laneFor = function (until, now, enterTime) {
    var i;
    for (i = 0; i < until.length; i++) {
      if (until[i] <= now) { until[i] = now + enterTime; return i; }
    }
    var best = 0, bestV = Infinity;
    for (i = 0; i < until.length; i++) {
      if (until[i] < bestV) { bestV = until[i]; best = i; }
    }
    if (bestV - now > 0.9) return -1; // 太挤，丢弃这条
    until[best] = now + enterTime;
    return best;
  };

  Layer.prototype._spawn = function (now) {
    var ctx = this.ctx;
    var W = this.W;
    var n = 0;
    while (this.idx < this.list.length && this.list[this.idx].t <= now && n < 40) {
      var c = this.list[this.idx++];
      n++;
      if (now - c.t > 1.2) continue;         // 跳转后不补放历史弹幕
      if (this.active.length > 140) continue; // 弹幕雨保护

      var k = Math.min(2.1, Math.max(0.78, this.H / 360));
      var fs = Math.max(11, Math.round(c.size * k * 0.86 * (this.scale || 1)));
      ctx.font = '600 ' + fs + 'px -apple-system,"PingFang SC","Microsoft YaHei",sans-serif';
      var w = ctx.measureText(c.text).width;

      if (c.mode === 4 || c.mode === 5) {
        var isTop = c.mode === 5;
        var until = isTop ? this.topUntil : this.botUntil;
        var lane = this._laneFor(until, now, 4.6);
        if (lane < 0) continue;
        this.active.push({
          text: c.text, color: c.color, fs: fs, w: w,
          mode: isTop ? 'top' : 'bottom',
          lane: lane,
          x: (W - w) / 2,
          born: now, life: 4,
          y: 0
        });
      } else {
        var sp = (W + w) / this.DUR;
        var lane2 = this._laneFor(this.laneUntil, now, (w / (W + w)) * this.DUR + 0.22);
        if (lane2 < 0) continue;
        this.active.push({
          text: c.text, color: c.color, fs: fs, w: w,
          mode: 'scroll',
          lane: lane2,
          x: W,
          speed: sp,
          born: now,
          y: 0
        });
      }
    }
  };

  Layer.prototype._draw = function (now) {
    var ctx = this.ctx;
    var W = this.W, H = this.H;
    ctx.clearRect(0, 0, W, H);
    if (!this.enabled) { this.active.length = 0; return; }

    ctx.textBaseline = 'alphabetic';
    ctx.lineJoin = 'round';
    ctx.miterLimit = 2;

    var out = [];
    for (var i = 0; i < this.active.length; i++) {
      var d = this.active[i];
      var x = d.x, y;

      if (d.mode === 'scroll') {
        x = d.x - d.speed * (now - d.born);
        if (x + d.w < -8) continue;
      } else {
        if (now - d.born > d.life) continue;
        x = (W - d.w) / 2;
      }

      var fixed = d.mode === 'top' || d.mode === 'bottom';
      if (d.mode === 'top') {
        y = 8 + d.lane * this.lh + d.fs;
      } else if (d.mode === 'bottom') {
        y = H * (this.area || 1) - 10 - d.lane * this.lh;
      } else {
        y = 8 + d.lane * this.lh + d.fs;
      }

      // 顶部/底部弹幕加半透明底衬，和滚动弹幕区分开、也更易读
      if (fixed) {
        ctx.globalAlpha = this.opacity * 0.32;
        ctx.fillStyle = '#000';
        var padX = 6, padY = d.fs * 0.32;
        roundRect(ctx, x - padX, y - d.fs - padY + 2,
                  d.w + padX * 2, d.fs + padY * 2, 5);
        ctx.fill();
      }

      ctx.globalAlpha = this.opacity;
      ctx.font = '500 ' + d.fs + 'px -apple-system,"PingFang SC","Microsoft YaHei",sans-serif';
      ctx.fillStyle = d.color;
      // 细描边 + 轻投影：比粗描边清爽，又能保证白字在亮画面上的可读性。
      // 密集时只给前 30 条描边控制开销。
      if (i < 30) {
        ctx.strokeStyle = 'rgba(0,0,0,.5)';
        ctx.lineWidth = Math.max(1.5, d.fs / 9);
        ctx.lineJoin = 'round';
        ctx.strokeText(d.text, x, y);
      }
      ctx.fillText(d.text, x, y);

      out.push(d);
    }
    ctx.globalAlpha = 1;
    this.active = out;
  };

  // 30fps 足够平滑，却能把一半的 canvas/CPU 让给视频解码。
  // 全屏 clearRect + 逐条 fillText 在低端机上是显著开销。
  Layer.prototype._frame = function () {
    if (!this._running) return;
    var nowMs = Date.now();
    var v = this.video;

    if (document.hidden) {                      // 后台别烧 CPU
      this._raf = requestAnimationFrame(this._frameBound);
      return;
    }
    if (nowMs - (this._lastPaint || 0) < 33) {  // 30fps 节流
      this._raf = requestAnimationFrame(this._frameBound);
      return;
    }
    this._lastPaint = nowMs;

    if (v && this.W) {
      var now = v.currentTime;
      if (now < this.last - 0.4 || now > this.last + 1.6) this.reset(now);
      this.last = now;
      if (this.enabled) {
        this._spawn(now);
        this._draw(now);
      }
    }
    this._raf = requestAnimationFrame(this._frameBound);
  };

  g.Danmaku = { parse: parse, parseAsync: parseAsync, Layer: Layer };
})(window);
