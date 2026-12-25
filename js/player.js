/*!
 * 本地播放器：video.m4s + audio.m4s 双流同步 / 弹幕 / 续播 / 自动连播
 */
(function (g) {
  'use strict';

  var F = null; // BiliParser
  var el = {};
  var urls = [];
  var cur = null;
  var layer = null;
  var hideTimer = 0;
  var syncTimer = 0;
  var saveTimer = 0;
  var resumePos = 0;
  var dragging = false;
  var isOpen = false;
  var queue = [];
  var qIdx = -1;
  var wakeLock = null;
  var files = {};
  var rate = 1;              // 当前倍速，音画微调的基准
  var fitCover = false;      // true=铺满裁切，false=完整适应
  var orientMode = 'auto';   // 'auto' 按视频宽高比自动转屏 | 'portrait' 强制竖屏 | 'landscape' 强制横屏
  var cb = { resolve: null, store: null, onProgress: null, onClose: null };

  var RATES = [0.75, 1, 1.25, 1.5, 2];
  var LOOP_MODES = ['off', 'all', 'one'];
  // off 顺序播完即停 / all 列表循环 / one 单集循环；记住上次的选择
  var loopMode = (function () {
    try {
      var v = localStorage.getItem('bcm.loop');
      return LOOP_MODES.indexOf(v) >= 0 ? v : 'off';
    } catch (e) { return 'off'; }
  })();
  var bgMode = false;        // 退到后台时只放音频
  var watchMs = 0;           // 本次播放累计观看毫秒
  var streakMs = 0;          // 「连续观看」累计：跨视频累加，暂停/切集都不清零
  var streakIds = {};        // 这一段覆盖了哪些视频
  var streakCount = 0;
  var pauseBreakTimer = 0;   // 暂停超过阈值就结算这一段
  var PAUSE_GAP = 0;         // 由 bind() 初始化
  var playsCounted = false;  // 本次会话是否已计一次播放

  function $(id) { return document.getElementById(id); }
  function esc(x) {
    return String(x == null ? '' : x).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function fmt(sec) { return F ? F.formatDuration(sec * 1000) : '0:00'; }

  function init(options) {
    F = g.BiliParser;
    cb = Object.assign({}, cb, options || {});

    el.player = $('player');
    el.stage = $('plStage');
    el.video = $('plVideo');
    el.audio = $('plAudio');
    el.canvas = $('plDanmaku');
    el.loading = $('plLoading');
    el.loadingText = $('plLoadingText');
    el.center = $('plCenter');
    el.ui = $('plUi');
    el.title = $('plTitle');
    el.sub = $('plSub');
    el.range = $('plRange');
    el.buf = $('plBuf');
    el.cur = $('plCur');
    el.dur = $('plDur');
    el.playIcon = $('plPlayIcon');
    el.toast = $('plToast');
    el.rateText = $('plRateText');
    el.dmBtn = $('plDm');
    el.loopBtn = $('plLoop');

    layer = new g.Danmaku.Layer(el.canvas);
    loadDmSet();

    bind();
    bindPlSheet();
    restoreTimer();
    // 给自动化测试留个入口（业务代码不依赖）
    g.__BCM_PLAYER__ = api;
    return api;
  }

  /* ---------------- 弹幕设置 / 分组面板 ---------------- */

  var DM_DEFAULT = { area: 1, opacity: 0.92, scale: 1 };
  var sheetItems = {};

  /** 只读设置，不改引擎状态 */
  function getDmSet() {
    var o = Object.assign({}, DM_DEFAULT);
    try {
      var raw = localStorage.getItem('bcm.dmset');
      if (raw) o = Object.assign(o, JSON.parse(raw) || {});
    } catch (e) { /* ignore */ }
    return o;
  }

  /** 启动时把设置应用到引擎一次 */
  function loadDmSet() {
    var o = getDmSet();
    layer.setArea(o.area);
    layer.setOpacity(o.opacity);
    layer.setScale(o.scale);
    return o;
  }

  function saveDmSet(patch) {
    // 注意：这里不能调 loadDmSet()——它会用旧值把刚应用的设置盖回去
    var o = getDmSet();
    Object.assign(o, patch || {});
    try { localStorage.setItem('bcm.dmset', JSON.stringify(o)); } catch (e) { /* ignore */ }
    return o;
  }

  /* ---------------- 定时关闭 ---------------- */

  var TIMER_PRESETS = [10, 20, 30, 45, 60, 90];
  var TIMER_MAX_SEC = 24 * 3600;
  var timerDeadline = 0;     // 截止时间戳（毫秒）；0 = 未启用
  var timerTick = null;

  function timerActive() { return timerDeadline > 0; }

  /** 提示：播放器开着用播放器内 toast；关着时落到 app 的全局 toast */
  function say(msg) {
    if (isOpen) { showToast(msg); return; }
    try { if (cb.toast) { cb.toast(msg); return; } } catch (e) { /* ignore */ }
    try {
      var t = document.getElementById('toast');
      if (t) { t.textContent = msg; t.classList.add('show'); setTimeout(function () { t.classList.remove('show'); }, 2200); }
    } catch (e) { /* ignore */ }
  }

  function notifyTimer() {
    try { if (cb.onTimerChange) cb.onTimerChange(); } catch (e) { /* ignore */ }
  }

  /** 「28:31」；超过 100 分钟用「2h05」压缩，避免按钮被撑宽 */
  function timerBtnText(ms) {
    var s = Math.max(0, Math.ceil(ms / 1000));
    var m = Math.floor(s / 60);
    if (m >= 100) return Math.floor(m / 60) + 'h' + ('0' + (m % 60)).slice(-2);
    return m + ':' + ('0' + (s % 60)).slice(-2);
  }

  /** 面板里用的完整写法：「28 分 31 秒」 */
  function fmtTimerLeft(ms) {
    var s = Math.max(0, Math.ceil(ms / 1000));
    var h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = s % 60;
    if (h) return h + ' 小时 ' + m + ' 分';
    if (m) return m + ' 分 ' + ss + ' 秒';
    return ss + ' 秒';
  }

  function paintTimer() {
    var btn = $('plTimer'), txt = $('plTimerText');
    if (!btn) return;
    var on = timerActive();
    btn.classList.toggle('on', on);
    if (txt) {
      txt.hidden = !on;
      txt.textContent = on ? timerBtnText(timerDeadline - Date.now()) : '';
    }
    var left = $('timerLeft');
    if (on && left) left.textContent = fmtTimerLeft(timerDeadline - Date.now());
  }

  function stopTimerTick() {
    if (timerTick) { clearInterval(timerTick); timerTick = null; }
  }

  function startTimerTick() {
    stopTimerTick();
    timerTick = setInterval(function () {
      if (!timerDeadline) return;
      if (Date.now() >= timerDeadline) { fireTimer(); return; }
      paintTimer();
    }, 500);
  }

  function applyNativeTimer(ms) {
    try {
      if (g.BiliNative && g.BiliNative.setExitTimer) g.BiliNative.setExitTimer(ms);
    } catch (e) { /* ignore */ }
  }

  function dropNativeTimer() {
    try {
      if (g.BiliNative && g.BiliNative.clearExitTimer) g.BiliNative.clearExitTimer();
    } catch (e) { /* ignore */ }
  }

  /**
   * 设定 N 秒后自动退出播放并清掉后台。
   * 计时同时交给原生 Handler：后台时 WebView 的定时器会被系统节流，到点不准；
   * 原生前台服务 + WakeLock 还在，到点能立刻回调 __onExitTimer。
   */
  function setTimerSec(sec) {
    sec = Math.round(Number(sec) || 0);
    if (sec <= 0) { clearTimer(); return; }
    if (sec > TIMER_MAX_SEC) sec = TIMER_MAX_SEC;
    timerDeadline = Date.now() + sec * 1000;
    try { localStorage.setItem('bcm.timer', String(timerDeadline)); } catch (e) { /* ignore */ }
    applyNativeTimer(sec * 1000);
    startTimerTick();
    paintTimer();
    notifyTimer();
  }

  function clearTimer(silent) {
    timerDeadline = 0;
    try { localStorage.removeItem('bcm.timer'); } catch (e) { /* ignore */ }
    dropNativeTimer();
    stopTimerTick();
    paintTimer();
    notifyTimer();
    if (!silent) say('已取消定时');
  }

  /** 到点：退出播放器 → 撤掉前台服务、通知、WakeLock，全部收干净 */
  function fireTimer() {
    if (!timerDeadline) return;
    timerDeadline = 0;
    try { localStorage.removeItem('bcm.timer'); } catch (e) { /* ignore */ }
    dropNativeTimer();
    stopTimerTick();
    paintTimer();
    notifyTimer();
    if (isOpen) { close('timer'); return; }   // close 里会停音轨、撤前台服务与通知栏
    say('定时结束');
  }

  // 原生到点回调（页面轮询同时兜底，重复触发无副作用）
  g.__onExitTimer = function () { fireTimer(); };

  /** 启动时恢复全局定时（关过播放器、甚至刷新页面都不丢） */
  function restoreTimer() {
    try {
      var saved = parseInt(localStorage.getItem('bcm.timer') || '0', 10);
      if (saved && saved > Date.now()) {
        timerDeadline = saved;
        applyNativeTimer(saved - Date.now());
        startTimerTick();
      } else if (saved) {
        localStorage.removeItem('bcm.timer');
        timerDeadline = 0;
      }
    } catch (e) { /* ignore */ }
    paintTimer();
    notifyTimer();
  }

  function timerSheetHTML() {
    var on = timerActive();
    var h = '<div class="pl-sheet-hd"><div><b>定时关闭</b><span>全局计时：跨视频持续，到点退出播放并清掉后台</span></div>' +
      '<button class="pl-sheet-x" data-plclose aria-label="关闭">×</button></div>';

    if (on) {
      h += '<div class="pl-timer-now"><span>剩余</span><b id="timerLeft">' +
        esc(fmtTimerLeft(timerDeadline - Date.now())) + '</b>' +
        '<button class="pl-timer-cancel" data-timercancel>取消定时</button></div>';
    }

    h += '<div class="pl-set-block"><div class="pl-set-label">多久之后关闭</div><div class="pl-chips">';
    TIMER_PRESETS.forEach(function (m) {
      h += '<button class="pl-chip" data-timer="' + m + '">' + m + ' 分钟</button>';
    });
    h += '</div></div>';

    h += '<div class="pl-timer-custom">' +
      '<label><span>自定义</span>' +
      '<input type="number" id="timerMin" min="1" max="1440" step="1" inputmode="numeric" placeholder="分钟" aria-label="自定义分钟数">' +
      '<em>分钟</em></label>' +
      '<button class="btn tiny primary" data-timerset>开始计时</button>' +
      '</div>' +
      '<p class="pl-set-note">从现在起按时间算，换集、连播、暂停、退出播放器都不会重置；到点会关掉播放器并停止后台播放。</p>';
    return h;
  }

  function dmSheetHTML() {
    var o = getDmSet();
    var areas = [
      [0.25, '1/4 屏'], [0.5, '半屏'], [0.75, '3/4 屏'], [1, '全屏']
    ];
    var h = '<div class="pl-sheet-hd"><div><b>弹幕设置</b><span>只影响显示，不改弹幕文件</span></div>' +
      '<button class="pl-sheet-x" data-plclose aria-label="关闭">×</button></div>';
    h += '<div class="pl-set-block"><div class="pl-set-label">显示区域</div><div class="pl-chips">';
    areas.forEach(function (a) {
      h += '<button class="pl-chip' + (Math.abs(o.area - a[0]) < 0.01 ? ' on' : '') +
        '" data-area="' + a[0] + '">' + a[1] + '</button>';
    });
    h += '</div><p class="pl-set-note">限制弹幕占用的高度，下方画面不被糊住。</p></div>';

    h += '<label class="pl-slider"><span>不透明度</span><b id="dmOpacityVal">' +
      Math.round(o.opacity * 100) + '%</b>' +
      '<input type="range" id="dmOpacity" min="20" max="100" step="5" value="' +
      Math.round(o.opacity * 100) + '"></label>';
    h += '<label class="pl-slider"><span>字号</span><b id="dmScaleVal">' +
      Math.round(o.scale * 100) + '%</b>' +
      '<input type="range" id="dmScale" min="80" max="140" step="5" value="' +
      Math.round(o.scale * 100) + '"></label>';
    return h;
  }

  function groupSheetHTML() {
    var list = [];
    try { list = (cb.groupOf && cur) ? cb.groupOf(cur) : []; } catch (e) { list = []; }
    sheetItems = {};
    var h = '<div class="pl-sheet-hd"><div><b>当前分组</b><span>' +
      (cur ? esc(cur.groupTitle || cur.title || '') : '') + '</span></div>' +
      '<button class="pl-sheet-x" data-plclose aria-label="关闭">×</button></div>';

    if (!list.length) {
      h += '<p class="pl-set-note" style="padding:12px 4px">这个视频没有同组内容。</p>';
      return h;
    }

    var idx = 0;
    list.forEach(function (it, i) { if (cur && it.id === cur.id) idx = i; });

    h += '<div class="pl-grp-hd">共 ' + list.length + ' 个 · 正在看第 ' + (idx + 1) + ' 个</div>';
    h += '<div class="pl-grp-list">';
    list.forEach(function (it) {
      sheetItems[it.id] = it;
      var pr = cb.progressOf ? cb.progressOf(it.id) : null;
      var pct = (pr && pr.dur) ? Math.min(100, pr.pos / pr.dur * 100) : 0;
      var on = cur && it.id === cur.id;
      h += '<button class="pl-grp-row' + (on ? ' on' : '') + '" data-plplay="' + esc(it.id) + '">' +
        '<span class="pl-grp-main"><b>' + esc(it.subTitle || it.title) + '</b>' +
        '<small>' + esc(F.formatDuration(it.duration)) +
        (pct > 1 ? ' · 已看 ' + Math.round(pct) + '%' : '') + '</small>' +
        (pct > 1 ? '<i class="pl-grp-bar"><em style="width:' + pct.toFixed(1) + '%"></em></i>' : '') +
        '</span>' +
        (on ? '<span class="pl-grp-now">播放中</span>' : '<svg class="pl-grp-ic"><use href="#i-play"/></svg>') +
      '</button>';
    });
    h += '</div>';
    return h;
  }

  function openPlSheet(kind) {
    var wrap = $('plSheetWrap'), box = $('plSheet');
    if (!wrap || !box) return;
    box.setAttribute('data-kind', kind);
    box.innerHTML = kind === 'dm' ? dmSheetHTML()
      : kind === 'timer' ? timerSheetHTML()
      : groupSheetHTML();
    wrap.hidden = false;
  }

  function closePlSheet() {
    var wrap = $('plSheetWrap');
    if (wrap) wrap.hidden = true;
  }

  function bindPlSheet() {
    var wrap = $('plSheetWrap');
    if (!wrap) return;
    wrap.addEventListener('click', function (e) {
      if (e.target.closest('[data-plclose]')) { closePlSheet(); return; }
      if (e.target.closest('[data-timercancel]')) {
        clearTimer();
        openPlSheet('timer');     // 面板切回"未定时"
        return;
      }
      if (e.target.closest('[data-timerset]')) {
        var inp = $('timerMin');
        var min = Math.round(Number(inp ? inp.value : 0));
        if (!isFinite(min) || min < 1 || min > 1440) { showToast('请输入 1~1440 分钟'); return; }
        setTimerSec(min * 60);
        openPlSheet('timer');     // 显示「剩余 …」+ 取消按钮
        return;
      }
      var chip = e.target.closest('.pl-chip');
      if (chip && chip.hasAttribute('data-timer')) {
        var tm = parseInt(chip.getAttribute('data-timer'), 10) || 0;
        setTimerSec(tm * 60);
        closePlSheet();
        showToast('定时 ' + tm + ' 分钟后关闭');
        return;
      }
      if (chip && chip.hasAttribute('data-area')) {
        var a = parseFloat(chip.getAttribute('data-area')) || 1;
        saveDmSet({ area: a });
        layer.setArea(a);
        wrap.querySelectorAll('.pl-chip').forEach(function (c) { c.classList.toggle('on', c === chip); });
        showToast('弹幕区域：' + chip.textContent);
        return;
      }
      var row = e.target.closest('[data-plplay]');
      if (row) {
        var it = sheetItems[row.getAttribute('data-plplay')];
        closePlSheet();
        if (it) open(it);
      }
    });

    wrap.addEventListener('input', function (e) {
      var t = e.target;
      if (t.id === 'dmOpacity') {
        var o = parseInt(t.value, 10);
        layer.setOpacity(o / 100);
        saveDmSet({ opacity: o / 100 });
        var lab = $('dmOpacityVal');
        if (lab) lab.textContent = o + '%';
      } else if (t.id === 'dmScale') {
        var sc = parseInt(t.value, 10);
        layer.setScale(sc / 100);
        saveDmSet({ scale: sc / 100 });
        var lab2 = $('dmScaleVal');
        if (lab2) lab2.textContent = sc + '%';
      }
    });
  }

  /* ---------------- 事件绑定 ---------------- */

  function bind() {
    var v = el.video, a = el.audio;

    $('plBack').addEventListener('click', function (e) { e.stopPropagation(); close(); });
    $('plPlay').addEventListener('click', function (e) { e.stopPropagation(); togglePlay(); });
    $('plBigPlay').addEventListener('click', function (e) { e.stopPropagation(); play(); });
    $('plPrev10').addEventListener('click', function (e) { e.stopPropagation(); seekBy(-10); });
    $('plNext10').addEventListener('click', function (e) { e.stopPropagation(); seekBy(10); });
    $('plFit').addEventListener('click', function (e) {
      e.stopPropagation();
      fitCover = !fitCover;
      applyFit();
      try { localStorage.setItem('bcm.fit', fitCover ? 'cover' : 'contain'); } catch (err) { }
      showToast(fitCover ? '铺满（裁切边缘）' : '适应（完整画面）');
    });
    $('plFull').addEventListener('click', function (e) { e.stopPropagation(); toggleFull(); });
    $('plDm').addEventListener('click', function (e) {
      e.stopPropagation();
      var on = !layer.enabled;
      layer.setEnabled(on);
      el.dmBtn.classList.toggle('off', !on);
      showToast(on ? '弹幕已开' : '弹幕已关');
    });
    $('plDmSet').addEventListener('click', function (e) { e.stopPropagation(); openPlSheet('dm'); });
    $('plTimer').addEventListener('click', function (e) { e.stopPropagation(); openPlSheet('timer'); });
    $('plGroup').addEventListener('click', function (e) { e.stopPropagation(); openPlSheet('group'); });
    $('plLoop').addEventListener('click', function (e) {
      e.stopPropagation();
      cycleLoop();
    });
    $('plRate').addEventListener('click', function (e) {
      e.stopPropagation();
      var r = v.playbackRate || 1;
      var i = RATES.indexOf(r);
      var next = RATES[(i + 1) % RATES.length];
      setRate(next);
      showToast('倍速 ' + next + 'x');
    });

    /* ---------- 手势：双击暂停 / 长按临时 3 倍速 ---------- */
    // 暂停超过这个时长才算这一段看完；测试可用 bcm.pausegap 覆盖
    try {
      var pg = parseInt(localStorage.getItem('bcm.pausegap'), 10);
      PAUSE_GAP = isFinite(pg) && pg > 0 ? pg : 3 * 60 * 1000;
    } catch (e) { PAUSE_GAP = 3 * 60 * 1000; }

    var tapTimer = 0, lastTapAt = 0, pressTimer = 0;
    var longPressed = false, boostSaved = null;
    // 手势状态
    var gesture = null;  // { id, x0, y0, mode: 'pending'|'seek', target }
    var seekPreview = 0;

    function uiToggle() {
      if (el.ui.classList.contains('hide')) { poke(true); }
      else if (!v.paused) { el.ui.classList.add('hide'); }
      else { poke(true); }
    }

    /** 双击时中央闪一下圆环，给个明确反馈 */
    function flashDblTap() {
      var d = $('plDblTap');
      if (!d) return;
      d.hidden = true;
      void d.offsetWidth;          // 强制重排以重启动画
      d.hidden = false;
      clearTimeout(flashDblTap._t);
      flashDblTap._t = setTimeout(function () { d.hidden = true; }, 520);
    }

    var BOOST_RATE = 2.5;   // 长按临时倍速：3x 变调补偿跟不上，2.5x 是听感与速度的折中

    function startBoost() {
      if (!v || v.paused) return;          // 暂停时长按不加速
      if (boostSaved == null) boostSaved = rate;
      setRate(BOOST_RATE, true);           // 临时加速，不写入偏好
      var b = $('plBoost');
      if (b) {
        var num = b.querySelector('b');
        if (num) num.textContent = BOOST_RATE + '×';
        b.hidden = false;
      }
    }

    function endBoost() {
      if (boostSaved == null) return;
      setRate(boostSaved, true);
      boostSaved = null;
      var b = $('plBoost');
      if (b) b.hidden = true;
    }

    /** 当前媒体总时长（后台时画面暂停，取音轨的） */
    function mediaDuration() {
      var d = v.duration;
      if ((!d || !isFinite(d)) && bgMode) d = el.audio.duration;
      return (d && isFinite(d) && d > 0) ? d : 0;
    }

    /**
     * 按「拖过屏幕宽度的比例」换算跳转量：拖满一屏 = 跳 50% 时长。
     * 留一半给精细定位，长视频拖一下仍能跳过一大段。
     */
    var SEEK_RATIO = 0.5;
    function seekDeltaToSec(px) {
      var w = (el.stage && el.stage.clientWidth) || 390;
      var dur = mediaDuration();
      if (!dur) return (px / w) * 60 * SEEK_RATIO;   // 拿不到时长：按 60 秒/屏折半
      return (px / w) * dur * SEEK_RATIO;
    }

    function showSeekHint(sec) {
      var h = $('plSeekHint');
      if (!h) return;
      if (!sec || Math.abs(sec) < 0.5) { h.hidden = true; return; }
      h.hidden = false;
      h.classList.toggle('rev', sec < 0);
      var sign = sec > 0 ? '+' : '-';
      var abs = Math.abs(sec);
      var main = abs >= 60 ? fmt(abs) : Math.round(abs) + 's';
      var dur = mediaDuration();
      var pct = dur ? ' · ' + Math.round((seekPreview / dur) * 100) + '%' : '';
      h.querySelector('b').textContent = sign + main;
      h.querySelector('span').textContent = (sec > 0 ? '快进' : '快退') + pct;
    }

    el.stage.addEventListener('pointerdown', function (e) {
      if (e.target.closest('button, input, .pl-seek')) return;
      longPressed = false;
      clearTimeout(pressTimer);
      pressTimer = setTimeout(function () {
        pressTimer = 0;
        longPressed = true;
        startBoost();
      }, 420);
      // 开始一次手势跟踪
      gesture = {
        id: e.pointerId,
        x0: e.clientX, y0: e.clientY,
        mode: 'pending',
        target: bgMode ? (el.audio.currentTime || 0) : (v.currentTime || 0),
      };
      try { el.stage.setPointerCapture(e.pointerId); } catch (err) { }
    }, { passive: false });

    el.stage.addEventListener('pointermove', function (e) {
      if (!gesture || e.pointerId !== gesture.id) return;
      if (longPressed) { gesture = null; return; }    // 长按时不快进
      var dx = e.clientX - gesture.x0;
      var dy = e.clientY - gesture.y0;
      if (gesture.mode === 'pending') {
        // 横向位移足够才进入拖动快进，避免和单击/双击混淆
        if (Math.abs(dx) >= 14 && Math.abs(dx) > Math.abs(dy) * 1.2) {
          gesture.mode = 'seek';
          clearTimeout(pressTimer);
          pressTimer = 0;
          clearTimeout(tapTimer);   // 取消待决单击
          lastTapAt = 0;
        } else if (Math.abs(dy) > Math.abs(dx) * 1.4 && Math.abs(dy) > 20) {
          gesture = null;           // 纵向滑动交给系统
          return;
        }
      }
      if (gesture.mode === 'seek') {
        e.preventDefault();
        var dur = mediaDuration();
        var delta = seekDeltaToSec(dx);
        seekPreview = dur ? Math.max(0, Math.min(dur, gesture.target + delta))
                          : Math.max(0, gesture.target + delta);
        showSeekHint(delta);
        paintRange(dur ? seekPreview / dur : 0);
        el.cur.textContent = fmt(seekPreview);
      }
    }, { passive: false });

    function endGesture(e) {
      clearTimeout(pressTimer);
      pressTimer = 0;
      endBoost();
      if (!gesture) return;
      var wasSeek = gesture.mode === 'seek';
      var t = seekPreview;
      gesture = null;
      $('plSeekHint').hidden = true;
      if (wasSeek) {
        // 应用拖动结果
        if (bgMode) {
          try { el.audio.currentTime = t; } catch (err) { }
          layer.reset(t);
        } else {
          seekTo(t);
        }
        // 吞掉随后的 click，避免误触暂停
        longPressed = true;
      }
    }
    el.stage.addEventListener('pointerup', endGesture, { passive: true });
    el.stage.addEventListener('pointercancel', endGesture, { passive: true });

    el.stage.addEventListener('click', function (e) {
      if (e.target.closest('button, input, .pl-seek')) return;
      if (longPressed) { longPressed = false; return; }   // 长按结束的那次 click 不算点击

      var now = Date.now();
      if (now - lastTapAt < 320) {                        // 双击 → 暂停/继续
        lastTapAt = 0;
        clearTimeout(tapTimer);
        togglePlay();
        flashDblTap();
        showToast(v.paused ? '已暂停' : '继续播放');
        poke(true);
        return;
      }
      lastTapAt = now;
      clearTimeout(tapTimer);
      tapTimer = setTimeout(function () { uiToggle(); }, 300);   // 单击稍等，避免和双击抢
    });

    el.range.addEventListener('input', function () {
      dragging = true;
      var d = v.duration || 0;
      var t = (Number(el.range.value) / 1000) * d;
      paintRange(t / (d || 1));
      el.cur.textContent = fmt(t);
    });
    el.range.addEventListener('change', function () {
      dragging = false;
      var d = v.duration || 0;
      seekTo((Number(el.range.value) / 1000) * d);
    });

    v.addEventListener('loadedmetadata', function () {
      refreshFit();
      el.dur.textContent = fmt(v.duration || 0);
      syncStage();
      // 拿到真实宽高比后决定是否转横屏
      if (isOpen) applyOrientation();
      var d = v.duration || 0;
      if (resumePos > 0.5 && (d <= 0 || resumePos < d - 0.2)) {
        try { v.currentTime = resumePos; } catch (err) { /* ignore */ }
        if (el.audio.src) {
          try { el.audio.currentTime = resumePos; } catch (err) { /* ignore */ }
        }
        layer.reset(resumePos);
        if (resumePos > 5) showToast('从 ' + fmt(resumePos) + ' 继续播放');
      }
      resumePos = 0;
      hideLoading();
      play();
    });

    v.addEventListener('progress', paintBuffer);
    v.addEventListener('canplay', hideLoading);
    v.addEventListener('playing', hideLoading);
    v.addEventListener('waiting', function () {
      if (v.currentTime > 0.2 && !v.paused) showLoading('缓冲中…');
    });
    v.addEventListener('error', function () {
      var src = el.video.currentSrc || el.video.src || '';
      showLoading('无法播放这个缓存…');
      // 先分清是「读取失败」还是「解码失败」：本地服务返回非 2xx 就是前者
      if (src.indexOf('http://127.0.0.1') === 0) {
        fetch(src, { method: 'HEAD' }).then(function (r) {
          if (r.ok) {
            showLoading('这个缓存无法解码，可能是 HEVC/HDR 编码，浏览器内核不支持。');
          } else {
            showLoading('读取缓存失败：HTTP ' + r.status + '\n（文件路径或权限有问题，重新扫描一次试试）');
          }
        }).catch(function () {
          showLoading('读取缓存失败：请求没到达本地服务。');
        });
      } else {
        showLoading('这个缓存无法解码，可能是 HEVC/HDR 编码，浏览器内核不支持。');
      }
    });

    v.addEventListener('play', onPlay);
    v.addEventListener('pause', onPause);
    v.addEventListener('timeupdate', function () {
      if (dragging) return;
      var d = v.duration || 0;
      el.cur.textContent = fmt(v.currentTime);
      paintRange(d ? v.currentTime / d : 0);
      paintBuffer();
      if (!d) {
        el.dur.textContent = '直播中';
      }
    });
    v.addEventListener('ratechange', function () {
      el.rateText.textContent = rateLabel(v.playbackRate || 1);
      if (el.audio.src) el.audio.playbackRate = v.playbackRate;
    });
    v.addEventListener('ended', onEnded);

    /**
     * 后台只放音轨时，音轨突然被暂停 → 只可能是系统或 Chromium 因音频焦点丢失把它停了。
     * 补一次正规暂停，避免"声音没了、界面还在播"。
     */
    a.addEventListener('pause', function () {
      if (!isOpen || !cur || !bgMode) return;
      setTimeout(function () {
        if (isOpen && cur && bgMode && a.paused && !a.ended) pauseExternal();
      }, 120);
    });

    a.addEventListener('error', function () {
      showToast('音轨读取失败，仅播放画面');
    });
    a.addEventListener('ended', function () {
      if (bgMode) onEnded();      // 后台只有音轨在跑，由它驱动连播
    });

    document.addEventListener('fullscreenchange', function () {
      setTimeout(syncStage, 60);
    });
    window.addEventListener('resize', function () { syncStage(); refreshFit(); });
    window.addEventListener('orientationchange', function () {
      setTimeout(syncStage, 200);
      setTimeout(syncStage, 600);
      setTimeout(refreshFit, 700);
    });

    document.addEventListener('keydown', onKey);
    document.addEventListener('visibilitychange', function () {
      if (!isOpen) { if (document.hidden) saveProgress(); return; }
      if (document.hidden) {
        flushWatch();
        saveProgress();
        // 退到后台：停画面、留声音，省电且能继续听
        if (!el.video.paused) {
          bgMode = true;
          el.video.pause();
        }
      } else if (bgMode) {
        bgMode = false;
        // 切回前台：接着同一次观看继续累加，不当作新的一次
        if (el.audio.src && !el.audio.paused) {
          try { el.video.currentTime = el.audio.currentTime; } catch (e) { /* ignore */ }
          play();
        }
        try { el.audio.playbackRate = rate; } catch (e) { /* ignore */ }
        RESYNC_COOLDOWN = Date.now() + 3000;
      }
    });
    window.addEventListener('pagehide', function () {
      flushWatch();
      saveProgress();
    });
  }

  function onKey(e) {
    if (!isOpen) return;
    var t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return;
    var k = e.key;
    if (k === ' ' || k === 'k') { e.preventDefault(); togglePlay(); }
    else if (k === 'ArrowLeft') { e.preventDefault(); seekBy(-5); }
    else if (k === 'ArrowRight') { e.preventDefault(); seekBy(5); }
    else if (k === 'ArrowUp') { e.preventDefault(); changeVolume(0.1); }
    else if (k === 'ArrowDown') { e.preventDefault(); changeVolume(-0.1); }
    else if (k === 'f') { toggleFull(); }
    else if (k === 'm') { toggleMute(); }
    else if (k === 'Escape') {
      if (!document.fullscreenElement) close();
    }
  }

  /* ---------------- 打开 / 关闭 ---------------- */

  /**
   * 铺满/适应。
   * 不能只靠 object-fit：部分机型 WebView 的视频走 SurfaceView 渲染，CSS 的
   * object-fit 不生效（用户反馈"点了没变化"）。这里直接用宽高 + 偏移算出裁切，
   * 改的是布局尺寸，任何渲染路径都得照做。
   */
  function applyFit() {
    if (!el.video) return;
    var stage = el.stage || el.player;
    var W = (stage && stage.clientWidth) || 0;
    var H = (stage && stage.clientHeight) || 0;
    var vw = el.video.videoWidth || 0;
    var vh = el.video.videoHeight || 0;

    var b = $('plFit');
    if (b) b.classList.toggle('on', !!fitCover);

    if (!fitCover || !W || !H || !vw || !vh) {
      el.video.classList.remove('cover');
      el.video.style.width = '';
      el.video.style.height = '';
      el.video.style.left = '';
      el.video.style.top = '';
      el.video.style.objectFit = '';
      return;
    }

    var scale = Math.max(W / vw, H / vh);
    var w = Math.round(vw * scale);
    var h = Math.round(vh * scale);
    el.video.classList.add('cover');
    el.video.style.objectFit = 'fill';
    el.video.style.width = w + 'px';
    el.video.style.height = h + 'px';
    el.video.style.left = Math.round((W - w) / 2) + 'px';
    el.video.style.top = Math.round((H - h) / 2) + 'px';
  }

  function refreshFit() { if (fitCover) applyFit(); }

  function loadFit() {
    try { fitCover = localStorage.getItem('bcm.fit') === 'cover'; } catch (e) { fitCover = false; }
    applyFit();
  }

  function loadOrient() {
    try {
      var m = localStorage.getItem('bcm.orient');
      if (m === 'landscape' || m === 'portrait' || m === 'auto') orientMode = m;
    } catch (e) { /* ignore */ }
  }

  function nativeOrient(mode) {
    try {
      if (window.BiliNative && window.BiliNative.setOrientation) {
        window.BiliNative.setOrientation(mode);
      }
    } catch (e) { /* ignore */ }
  }

  /** 视频是横屏还是竖屏（宽 > 高 算横屏） */
  function isLandscapeVideo() {
    // 注意：这里在 bind() 作用域之外，不能用 bind 里的局部变量 v；
    // 也不能把局部变量叫 el（会遮蔽模块级的元素缓存对象）
    var vid = el.video;
    var w = (vid && vid.videoWidth) || 0, h = (vid && vid.videoHeight) || 0;
    return w > 0 && h > 0 && w > h;
  }

  /**
   * 按视频宽高比决定屏幕方向：
   * 横屏视频 → 真的转成横屏（否则竖屏里只有中间一小条）
   * 竖屏视频 → 保持竖屏
   */
  function applyOrientation() {
    if (orientMode === 'landscape') { nativeOrient('landscape'); return; }
    if (orientMode === 'portrait') { nativeOrient('portrait'); return; }
    // auto = 按视频比例：横屏视频转横屏，竖屏视频保持竖屏
    nativeOrient(isLandscapeVideo() ? 'sensor_landscape' : 'portrait');
  }

  function setImmersive(on) {
    try {
      if (window.BiliNative && window.BiliNative.setImmersive) {
        window.BiliNative.setImmersive(!!on);
      }
    } catch (e) { /* ignore */ }
  }

  function open(item, opts) {
    opts = opts || {};
    if (!item) return false;

    var m = cb.resolve ? cb.resolve(item) : null;
    if (!m || !m.video) {
      return false;
    }

    cleanupMedia();
    stopSync();
    stopAutoSave();
    cur = item;
    files = m;

    if (opts.queue && opts.queue.length) {
      queue = opts.queue.filter(function (x) { return x.hasVideo; });
      qIdx = queue.findIndex(function (x) { return x.id === item.id; });
      if (qIdx < 0) { queue = [item]; qIdx = 0; }
    } else {
      queue = [item];
      qIdx = 0;
    }

    el.title.textContent = item.subTitle ? item.title + ' · ' + item.subTitle : item.title;
    el.sub.textContent = [item.owner, item.qualityLabel, item.complete ? '' : '未下载完整']
      .filter(Boolean).join(' · ');

    // 恢复上次用的倍速（长按临时加速不写偏好）
    var prefRate = loadRate();
    rate = prefRate;
    el.rateText.textContent = rateLabel(prefRate);
    // defaultPlaybackRate 必须一起设：换 src 后浏览器会把 playbackRate 重置回默认值
    applyPitchMode(prefRate);
    el.video.defaultPlaybackRate = prefRate;
    el.audio.defaultPlaybackRate = prefRate;
    el.video.playbackRate = prefRate;
    el.audio.playbackRate = prefRate;
    el.dmBtn.classList.toggle('off', !layer.enabled);
    renderLoopIcon();

    layer.setList([]);
    if (m.danmaku && (m.danmaku.url || m.danmaku.text)) {
      var dmText = m.danmaku.url
        ? fetch(m.danmaku.url).then(function (r) { return r.text(); })
        : m.danmaku.text();
      dmText.then(function (txt) {
        if (!(cur && cur.id === item.id)) return;
        // 分片解析：几十 MB 的弹幕文件也不卡主线程
        var job = g.Danmaku.parseAsync ? g.Danmaku.parseAsync(txt) : Promise.resolve(g.Danmaku.parse(txt));
        return job.then(function (list) {
          if (!list.length) return;
          if (!(cur && cur.id === item.id)) return;   // 解析期间可能已经切集
          layer.setList(list);
          showToast('已载入 ' + list.length + ' 条弹幕');
        });
      }).catch(function () { /* 无弹幕也能播 */ });
    }

    isOpen = true;
    el.player.hidden = false;

    // 全局定时跨视频/跨播放器会话持续：换集进来不重置，只把剩余时间重挂给原生
    if (timerActive()) {
      applyNativeTimer(timerDeadline - Date.now());
      startTimerTick();
    }
    paintTimer();
    notifyTimer();
    setImmersive(true);
    loadFit();
    loadOrient();
    // 进入播放器先解除锁定，等元数据到了再按真实宽高比转屏
    nativeOrient('unspecified');
    el.player.setAttribute('aria-hidden', 'false');
    document.body.style.overflow = 'hidden';
    el.ui.classList.remove('hide');
    el.center.hidden = false;
    // 这里不结算「连续观看」——自动连播/手动切集都算同一段
    clearPauseBreak();
    showLoading('正在载入缓存…');
    watchMs = 0;
    playsCounted = false;
    stallSince = 0;
    stallPaused = false;
    RESYNC_COOLDOWN = 0;
    NUDGE_SINCE = 0;
    SEEK_HOLD = 0;
    lastV = 0;
    layer.attach(el.video);
    syncStage();

    // 先取回上次观看进度，再挂载媒体，避免 loadedmetadata 抢跑
    var rec = cb.store
      ? Promise.resolve(cb.store.get(item.id)).catch(function () { return null; })
      : Promise.resolve(null);

    rec.then(function (r) {
      if (!isOpen || !cur || cur.id !== item.id) return;
      resumePos = r && r.pos ? Number(r.pos) || 0 : 0;
      if (r && r.finished) resumePos = 0;
      attachSources(m, item);
      startSync();
      startAutoSave();
    });

    requestWakeLock();
    setMediaSession(item);
    return true;
  }

  function attachSources(m, item) {
    el.video.muted = !!m.audio;
    el.video.src = srcOf(m.video, 'video');
    if (m.audio) {
      el.audio.src = srcOf(m.audio, 'audio');
      try { el.audio.volume = 1; } catch (e) { /* ignore */ }
      duckSaved = null;
    } else {
      el.audio.removeAttribute('src');
      try { el.audio.load(); } catch (e) { /* ignore */ }
    }
    // 兜底：万一 loadedmetadata 没触发 play
    setTimeout(function () {
      if (isOpen && cur && cur.id === item.id && el.video.readyState >= 1 && el.video.paused) play();
    }, 600);
  }

  function close(reason) {
    if (!isOpen) return;
    // 定时是全局睡眠定时：退出播放器不清，到点或用户取消才清
    flushWatch();
    clearPauseBreak();
    flushSession();
    saveProgress();
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(function () {});
    }
    isOpen = false;
    el.player.hidden = true;
    el.player.setAttribute('aria-hidden', 'true');
    setImmersive(false);
    nativeOrient('portrait');      // 退出播放器回竖屏，列表页保持竖向
    document.body.style.overflow = '';
    el.video.pause();
    el.audio.pause();
    layer.stop();
    layer.setList([]);
    bgMode = false;
    if (window.BiliNative && window.BiliNative.stopPlayback) {
      try { window.BiliNative.stopPlayback(); } catch (e) { /* ignore */ }
    }
    try {
      if (g.BiliNative && g.BiliNative.mediaState) {
        g.BiliNative.mediaState(JSON.stringify({ title: '缓存管家', playing: false }));
      }
    } catch (e) { /* ignore */ }
    stopSync();
    stopAutoSave();
    releaseWakeLock();
    var closedId = cur ? cur.id : null;
    cleanupMedia();
    cur = null;
    if (cb.onClose) cb.onClose(closedId, reason || '');
  }

  function cleanupMedia() {
    try { el.video.pause(); } catch (e) { /* ignore */ }
    try { el.video.removeAttribute('src'); el.video.load(); } catch (e) { /* ignore */ }
    try { el.audio.pause(); el.audio.removeAttribute('src'); el.audio.load(); } catch (e) { /* ignore */ }
    urls.forEach(function (u) { URL.revokeObjectURL(u); });
    urls = [];
  }

  function blobUrl(file, mime) {
    var b = file.slice(0, file.size, mime);
    var u = URL.createObjectURL(b);
    urls.push(u);
    return u;
  }

  /** 原生壳给的是 http://127.0.0.1 地址，浏览器给的是 File，统一成一个入口 */
  function srcOf(obj, kind) {
    if (!obj) return '';
    if (obj.url) return obj.url;
    return blobUrl(obj, mimeFor(obj, kind));
  }

  /** 按扩展名推断 MIME，兼容 m4s / mp4 / webm / ts */
  function mimeFor(file, kind) {
    var name = (file && file.name) || '';
    var ext = name.split('.').pop().toLowerCase();
    if (ext === 'webm') return kind + '/webm';
    if (ext === 'ts') return 'video/mp2t';
    if (ext === 'm4a') return 'audio/mp4';
    if (ext === 'ogg' || ext === 'opus') return 'audio/ogg';
    if (ext === 'flv' || ext === 'blv') return 'video/x-flv';
    return kind + '/mp4';
  }

  /* ---------------- 播放控制 ---------------- */

  function play() {
    var p = el.video.play();
    if (p && p.catch) {
      p.catch(function () {
        el.center.hidden = false;
        el.ui.classList.remove('hide');
      });
    }
  }

  function togglePlay() {
    if (el.video.paused) play(); else el.video.pause();
  }

  /**
   * 外部要求暂停（另一个 App 抢走音频焦点 / 通知栏 / 耳机键）。
   * 必须走完整暂停流程：退出后台模式、更新按钮、结算进度、撤掉前台服务。
   *
   * 以前的实现只有 el.audio.pause()：声音停了，但 bgMode 还是 true、图标还是"播放中"、
   * 通知栏也挂着 —— 用户看到的就是"不会暂停，只是变成无声播放"。
   */
  function pauseExternal() {
    if (!cur) return;
    var wasBg = bgMode;

    // 后台只放音轨时，画面停在切后台那一刻；先把画面跳到音轨的实际位置，
    // 否则回到前台一按播放，会从切后台的位置重听一遍。
    if (wasBg && el.audio.src && isFinite(el.audio.currentTime) && el.audio.currentTime > 0) {
      try { el.video.currentTime = el.audio.currentTime; } catch (e) { /* ignore */ }
    }

    bgMode = false;
    if (el.audio.src && !el.audio.paused) {
      try { el.audio.pause(); } catch (e) { /* ignore */ }
    }
    if (!el.video.paused) {
      el.video.pause();          // 触发 onPause，走正常收尾
    } else if (wasBg) {
      onPause();                 // 后台时画面本来就暂停着，不会触发事件，手动补一次
    }
  }

  function flushWatch() {
    if (cur && watchMs > 0 && cb.onWatch) {
      cb.onWatch(cur.id, watchMs, 0);
    }
    watchMs = 0;
  }

  /** 一次观看结束：暂停/切集/关闭时结算，给统计页的「耐心」用 */
  /**
   * 结算一段「连续观看」。
   * 不是"看完一个视频"，而是"一直坐着看到停"：切集、自动连播都不切段，
   * 只有退出播放器、或暂停超过 PAUSE_GAP 才算这一段结束。
   */
  function flushSession() {
    if (streakMs >= 3000 && cb.onSession) {
      cb.onSession(cur ? cur.id : '', Math.round(streakMs), streakCount);
    }
    streakMs = 0;
    streakIds = {};
    streakCount = 0;
  }

  function armPauseBreak() {
    clearTimeout(pauseBreakTimer);
    if (!PAUSE_GAP) return;
    pauseBreakTimer = setTimeout(function () {
      pauseBreakTimer = 0;
      flushSession();
    }, PAUSE_GAP);
  }

  function clearPauseBreak() {
    clearTimeout(pauseBreakTimer);
    pauseBreakTimer = 0;
  }

  function onPlay() {
    clearPauseBreak();
    if (!playsCounted && cur && cb.onWatch) {
      playsCounted = true;
      cb.onWatch(cur.id, 0, 1);
    }
    el.center.hidden = true;
    el.playIcon.firstElementChild.setAttribute('href', '#i-pause');
    if (el.audio.src) {
      el.audio.currentTime = el.video.currentTime;
      var ap = el.audio.play();
      if (ap && ap.catch) ap.catch(function () {});
    }
    poke(true);
    requestWakeLock();
    if (window.BiliNative && window.BiliNative.startPlayback) {
      try { window.BiliNative.startPlayback(); } catch (e) { /* ignore */ }
    }
    pushNativeState();
  }

  function onPause() {
    el.center.hidden = false;
    el.playIcon.firstElementChild.setAttribute('href', '#i-play');
    el.ui.classList.remove('hide');
    if (!bgMode) {
      el.audio.pause();
      if (window.BiliNative && window.BiliNative.stopPlayback) {
        try { window.BiliNative.stopPlayback(); } catch (e) { /* ignore */ }
      }
    }
    // 暂停只是停一下：超过 PAUSE_GAP 才由定时器收尾。
    // 切后台时声音还在放（bgMode），不算"停"，不能起这个计时器。
    if (bgMode) clearPauseBreak(); else armPauseBreak();
    flushWatch();
    saveProgress();
    releaseWakeLock();
    pushNativeState();
  }

  /** 手动暂停时把这次观看先记账，但保留会话可继续累加 */
  function settleIfPaused() {
    // 不重置 sessMs，继续暂停-播放会继续累加
  }

  function onEnded() {
    if (loopMode === 'one') {
      seekTo(0);
      play();
      return;
    }
    flushWatch();
    saveProgress(true);
    setTimeout(function () {
      if (next()) return;
      if (loopMode === 'all' && queue.length) {
        open(queue[0], { queue: queue });
        return;
      }
      showToast('已播完');
      setTimeout(close, 650);
    }, 300);
  }

  function renderLoopIcon() {
    if (!el.loopBtn) return;
    var use = el.loopBtn.querySelector('use');
    if (use) use.setAttribute('href', '#i-loop-' + loopMode);
    el.loopBtn.classList.toggle('on', loopMode !== 'off');
  }

  function cycleLoop() {
    loopMode = LOOP_MODES[(LOOP_MODES.indexOf(loopMode) + 1) % LOOP_MODES.length];
    try { localStorage.setItem('bcm.loop', loopMode); } catch (e) { /* ignore */ }
    renderLoopIcon();
    showToast({ off: '顺序播放', all: '列表循环', one: '单集循环' }[loopMode]);
  }

  function prev() {
    // 播了 3 秒以上就回到本集开头，否则跳上一集（跟常见播放器一致）
    if (el.video.currentTime > 3) { seekTo(0); return true; }
    for (var i = qIdx - 1; i >= 0; i--) {
      if (cb.resolve && cb.resolve(queue[i])) {
        open(queue[i], { queue: queue });
        return true;
      }
    }
    seekTo(0);
    return false;
  }

  function next() {
    for (var i = qIdx + 1; i < queue.length; i++) {
      if (cb.resolve && cb.resolve(queue[i])) {
        open(queue[i], { queue: queue });
        return true;
      }
    }
    return false;
  }

  function seekTo(t) {
    if (!isFinite(t)) return;
    t = Math.max(0, t);
    // 刚切集时元数据还没到，直接写 currentTime 会被丢掉（锁屏/通知栏拖动会遇到）
    if (el.video.readyState < 1) {
      resumePos = t;
      layer.reset(t);
      return;
    }
    var d = el.video.duration || 0;
    if (d > 0) t = Math.min(t, Math.max(0, d - 0.2));
    try { el.video.currentTime = t; } catch (e) { /* ignore */ }
    if (el.audio.src) { try { el.audio.currentTime = t; } catch (e) { /* ignore */ } }
    SEEK_HOLD = Date.now() + 1500;    // 等两边都定位完再恢复硬对齐
    AUDIO_SEEK_CD = Date.now() + 800; // 刚手动 seek 过，别立刻再拽音轨
    NUDGE_SINCE = 0;
    lastV = t;
    layer.reset(t);
    pushNativeState();
  }

  function seekBy(delta) {
    seekTo(Math.max(0, Math.min((el.video.duration || 0), el.video.currentTime + delta)));
    showToast((delta > 0 ? '前进 ' : '后退 ') + Math.abs(delta) + ' 秒');
  }

  function rateLabel(r) {
    return (r % 1 === 0 ? r.toFixed(1) : String(r)) + 'x';
  }

  /**
   * 始终保持音调（preservesPitch）。
   * 曾经为了防断音在高倍速关掉它，结果声音变成尖细快放——"极其奇怪"。
   * 断音的根因是同步逻辑反复重定位，已在 3.4.8 修掉，所以这里恢复常开。
   */
  function applyPitchMode(r) {
    var keepPitch = true;
    [el.video, el.audio].forEach(function (m) {
      if (!m) return;
      try { m.preservesPitch = keepPitch; } catch (e) { }
      try { m.mozPreservesPitch = keepPitch; } catch (e) { }
      try { m.webkitPreservesPitch = keepPitch; } catch (e) { }
    });
  }

  function setRate(r, keep) {
    rate = r;
    applyPitchMode(r);
    RATE_CHANGED_AT = Date.now();
    NUDGE_SINCE = 0;
    // 倍速刚变，给音轨一点重新缓冲的时间，别马上判卡顿/硬对齐
    SEEK_HOLD = Math.max(SEEK_HOLD, Date.now() + 800);
    el.video.defaultPlaybackRate = r;
    el.audio.defaultPlaybackRate = r;
    el.video.playbackRate = r;
    el.audio.playbackRate = r;
    el.rateText.textContent = rateLabel(r);
    // 记住用户选的倍速（长按临时加速不写，keep=true 时跳过）
    if (!keep) { try { localStorage.setItem('bcm.rate', String(r)); } catch (e) { } }
  }

  function loadRate() {
    var r = 1;
    try { r = parseFloat(localStorage.getItem('bcm.rate') || '1'); } catch (e) { }
    if (!isFinite(r) || RATES.indexOf(r) < 0) r = 1;
    return r;
  }

  /**
   * 被系统要求"压低"（通知提示音等）：只是把音量降下来，画面声音都不断。
   * 记录压低前的音量，焦点回来还原，不覆盖用户自己调的音量。
   */
  var duckSaved = null;

  function setDuck(on) {
    if (on) {
      if (duckSaved) return;
      duckSaved = { a: el.audio.volume, v: el.video.volume };
      try { el.audio.volume = Math.max(0, duckSaved.a * 0.22); } catch (e) { /* ignore */ }
      try { el.video.volume = Math.max(0, duckSaved.v * 0.22); } catch (e) { /* ignore */ }
    } else {
      if (!duckSaved) return;
      try { el.audio.volume = duckSaved.a; } catch (e) { /* ignore */ }
      try { el.video.volume = duckSaved.v; } catch (e) { /* ignore */ }
      duckSaved = null;
    }
  }

  function changeVolume(delta) {
    var v = Math.max(0, Math.min(1, (el.audio.volume || 1) + delta));
    el.audio.volume = v;
    el.video.volume = v;
    showToast('音量 ' + Math.round(v * 100) + '%');
  }

  function toggleMute() {
    var m = !(el.audio.muted || el.video.muted);
    el.audio.muted = m;
    el.video.muted = m || !!files.audio;
    showToast(m ? '已静音' : '取消静音');
  }

  /* ---------------- 同步 ---------------- */

  /** 后台模式下画面是暂停的，只有音轨在跑；判断"在播"必须把音轨算进去 */
  function isPlayingNow() {
    if (!cur) return false;
    if (!el.video.paused && !el.video.ended) return true;
    return bgMode && !!el.audio.src && !el.audio.paused && !el.audio.ended;
  }

  function startSync() {
    stopSync();
    var last = Date.now();
    syncTimer = setInterval(function () {
      var now = Date.now();
      var dt = now - last;
      last = now;
      if (!cur) return;

      // 观看时长按真实经过的时间累计；后台听音频同样计入。
      // 后台 WebView 计时器会被系统节流到 1 秒甚至更久才触发一次，dt 上限放宽到 60s，
      // 否则一切后台时长就被当作"停顿"丢掉了。
      if (isPlayingNow() && dt > 0 && dt < 60000) {
        watchMs += dt;
        streakMs += dt;
        if (cur && !streakIds[cur.id]) { streakIds[cur.id] = 1; streakCount++; }
      }

      if (!el.audio.src || el.video.paused) return;
      syncStep();
    }, 400);
  }

  /**
   * 音画同步一步。
   * 旧做法：漂移超 0.3s 就把音轨硬切回画面 —— 硬切会丢掉 WebView 已缓冲的音频，
   * 每切一次就是一声爆音；两路吞吐稍有差池就每 400ms 切一次，听起来就是"杂音"。
   * 新做法：
   *   ≤0.4s        不动（人耳无感）
   *   0.4~1.2s     音轨播放率微调 ±6%，几秒内悄悄追上（preservesPitch 默认开，不变调）
   *   >1.2s        才硬切；切完冷却 5 秒，不允许连续切
   *   微调 8 秒还追不上（音轨持续卡顿）也升级成硬切
   */
  var RESYNC_COOLDOWN = 0;
  var NUDGE_SINCE = 0;
  var stallSince = 0;
  var stallPaused = false;
  var lastV = 0;             // 上一次看到的画面位置，用来识别"外部回拖"
  var SEEK_HOLD = 0;         // seek 后的一小段宽限期，期间不做硬对齐
  var AUDIO_SEEK_CD = 0;     // 音轨重新定位冷却：太频繁会反复重新缓冲 → 卡顿
  var VIDEO_SEEK_CD = 0;     // 画面追音轨的冷却
  var RATE_CHANGED_AT = 0;   // 刚改过倍速的瞬间不做卡顿判断

  /**
   * 把音轨对齐到指定位置。
   * 关键：必须加冷却。音轨 seek 后要重新解码/缓冲，如果每个 tick 都拽一次，
   * 就会出现「一直卡、一直从头缓冲」——这是快进/加速后卡顿的主因。
   */
  function syncAudioTo(t, force) {
    var now = Date.now();
    if (!force && now < AUDIO_SEEK_CD) return false;
    AUDIO_SEEK_CD = now + 1600;
    try { el.audio.currentTime = t; } catch (e) { /* ignore */ }
    try { el.audio.playbackRate = rate; } catch (e) { /* ignore */ }
    if (el.audio.paused && !el.video.paused && !el.video.ended) {
      var p = el.audio.play();
      if (p && p.catch) p.catch(function () { });
    }
    return true;
  }

  function syncStep() {
    var v = el.video.currentTime, a = el.audio.currentTime;
    var diff = a - v;
    var now = Date.now();

    // 画面位置突然往回跳 = 用户在拖进度 / 外部 seek。
    // 这时绝不能拿音轨位置把它拽回去（否则 seek 直接失效），
    // 先暂停硬对齐，等音轨自己跟上。
    if (Math.abs(v - lastV) > 2.0) {
      // 外部 seek（进度条/拖动/系统控件）——前后跳都算。
      // 立刻把音轨接上，否则它会一直在原地播、音画差出好几秒。
      SEEK_HOLD = now + 1200;
      lastV = v;
      syncAudioTo(v, true);
      return;
    }
    lastV = v;

    // 画面卡住（解码慢 / 缓冲）时先把音轨停住。
    // 否则音轨一直往前跑、画面停在原地，累积到一定程度只能把音轨往回拽，
    // 听起来就是「突然回退一段、重说半句话」。
    if (el.video.readyState < 3 && !el.video.paused && !el.video.ended) {
      // 刚切倍速/刚 seek 时 readyState 会短暂掉下来，别当成卡顿把音轨停掉
      if (now - RATE_CHANGED_AT < 1200 || now < SEEK_HOLD) { stallSince = 0; return; }
      // 3 倍速下画面解码经常追不上，此时停音轨只会让声音一段一段的。
      // 让音轨继续，画面靠后面的硬对齐跳帧追上。
      if (rate >= 2.5) { stallSince = 0; return; }
      if (!stallSince) stallSince = now;
      if (now - stallSince > 700 && !el.audio.paused) {
        stallPaused = true;
        try { el.audio.pause(); } catch (e) { /* ignore */ }
      }
      return;
    }
    stallSince = 0;
    if (stallPaused) {
      stallPaused = false;
      if (!el.video.paused && el.audio.src) {
        AUDIO_SEEK_CD = 0;            // 卡顿恢复允许立刻对齐一次
        syncAudioTo(el.video.currentTime);
      }
    }

    // 高倍速下频繁微调倍速本身就会造成杂音/断音，容差放宽、只做硬对齐
    var tol = rate >= 2.5 ? 0.9 : 0.4;
    if (Math.abs(diff) <= tol) {
      NUDGE_SINCE = 0;
      if (Math.abs(el.audio.playbackRate - rate) > 0.001) {
        try { el.audio.playbackRate = rate; } catch (e) { }
      }
      return;
    }

    if (!NUDGE_SINCE) NUDGE_SINCE = now;
    var escalate = (now - NUDGE_SINCE) > 8000 && now >= RESYNC_COOLDOWN;

    var hardTol = rate >= 2.5 ? 2.0 : 1.2;
    if ((Math.abs(diff) > hardTol || escalate) && now >= SEEK_HOLD) {
      NUDGE_SINCE = 0;

      // 原则：只往前对齐，谁都不回退。
      // 音轨领先 → 让画面追上去（视觉上跳一小段，声音连续）；
      // 画面领先 → 让音轨往前跳（跳过一小段，绝不是重播）。
      if (diff > 0) {
        if (now < VIDEO_SEEK_CD || now < RESYNC_COOLDOWN) return;
        VIDEO_SEEK_CD = now + 1500;
        RESYNC_COOLDOWN = now + 5000;
        try { el.video.currentTime = a; } catch (e) { return; }
      } else {
        // 音轨落后：允许强制对齐一次（cooldown 只限制频率，不阻止首次追上）
        syncAudioTo(v, true);
        RESYNC_COOLDOWN = now + 800;
      }
      return;
    }

    // 音轨落后（刚开播时音轨缓冲慢，很常见）：往前跳是安全的——
    // 跳过的是还没播出的内容，不会重播。用 6% 微调追 1 秒要 16 秒，太慢。
    if (diff < -0.6) {
      // 音轨落后多半是刚 seek / 刚换倍速还在缓冲，交给 syncAudioTo 限流
      syncAudioTo(v);
      return;
    }

    // 高倍速不做微调（3x 上下浮动 6% 会造成明显音质抖动）
    if (rate >= 2.5) return;

    // 音轨领先 0.4~1.2s：让音轨减速 6%，画面慢慢追平（不回退、不跳）
    var adj = diff > 0 ? rate * 0.94 : rate * 1.06;
    try {
      if (Math.abs(el.audio.playbackRate - adj) > 0.001) el.audio.playbackRate = adj;
    } catch (e) { /* ignore */ }
  }

  function stopSync() {
    if (syncTimer) clearInterval(syncTimer);
    syncTimer = 0;
  }

  function startAutoSave() {
    stopAutoSave();
    saveTimer = setInterval(function () {
      if (!isPlayingNow()) return;
      saveProgress();
      flushWatch();      // 后台听可能持续很久，边播边落盘
      // 后台会话不中断，不结算，继续累加
      pushNativeState();
    }, 5000);
  }

  function stopAutoSave() {
    if (saveTimer) clearInterval(saveTimer);
    saveTimer = 0;
  }

  function saveProgress(finishedForce) {
    if (!cur || !cb.store) return;
    var d = el.video.duration || 0;
    if (!d || !isFinite(d)) return;
    var pos = el.video.currentTime || 0;
    // 只有真的播到接近结尾才算看完；短片段不能用「剩 5 秒」来判断
    var finished = !!finishedForce || (d > 0 && pos / d > 0.965);
    cb.store.put({
      id: cur.id,
      pos: finished ? 0 : pos,
      dur: d,
      at: Date.now(),
      finished: !!finished
    });
    if (cb.onProgress) cb.onProgress(cur.id, finished ? 0 : pos, d, !!finished);
  }

  /* ---------------- UI ---------------- */

  function poke(force) {
    el.ui.classList.remove('hide');
    if (hideTimer) clearTimeout(hideTimer);
    if (el.video.paused) return;
    hideTimer = setTimeout(function () {
      if (!el.video.paused) el.ui.classList.add('hide');
    }, 3200);
  }

  function paintRange(ratio) {
    var p = Math.max(0, Math.min(1, ratio || 0)) * 100;
    el.range.value = Math.round(p * 10);
    el.range.style.setProperty('--p', p.toFixed(2) + '%');
  }

  /** 缓冲进度条：显示已缓冲到哪（本地文件通常瞬间 100%） */
  function paintBuffer() {
    if (!el.buf) return;
    try {
      var v = el.video;
      var d = v.duration || 0;
      if (!d || !v.buffered || !v.buffered.length) { el.buf.style.width = '0%'; return; }
      var end = v.buffered.end(v.buffered.length - 1);
      el.buf.style.width = Math.min(100, (end / d) * 100).toFixed(1) + '%';
    } catch (e) { /* ignore */ }
  }

  function showLoading(text) {
    el.loading.hidden = false;
    el.loadingText.textContent = text || '正在载入…';
  }
  function hideLoading() {
    el.loading.hidden = true;
  }

  var toastTimer = 0;

  /**
   * 把弹幕画布对齐到视频实际显示区域（object-fit: contain 之后的内容框）
   * 否则竖屏加黑边时画布会铺满全屏，字号被放大数倍
   */
  function syncStage() {
    if (!el.canvas || !el.stage) return;
    var stage = el.stage.getBoundingClientRect();
    var vw = el.video.videoWidth || 0;
    var vh = el.video.videoHeight || 0;
    if (!vw || !vh || !stage.width || !stage.height) {
      el.canvas.style.left = '0px';
      el.canvas.style.top = '0px';
      el.canvas.style.width = '100%';
      el.canvas.style.height = '100%';
    } else {
      var s = Math.min(stage.width / vw, stage.height / vh);
      var w = Math.round(vw * s);
      var h = Math.round(vh * s);
      el.canvas.style.left = Math.round((stage.width - w) / 2) + 'px';
      el.canvas.style.top = Math.round((stage.height - h) / 2) + 'px';
      el.canvas.style.width = w + 'px';
      el.canvas.style.height = h + 'px';
    }
    layer.resize();
  }
  function showToast(text) {
    el.toast.textContent = text;
    el.toast.classList.add('show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.toast.classList.remove('show'); }, 1600);
  }

  /**
   * 旋转按钮：在「自动（按视频）」/「强制横屏」/「强制竖屏」之间切。
   * 不再用浏览器 Fullscreen API —— WebView 里 screen.orientation.lock 基本无效，
   * 竖着播横屏视频只能看到中间一小条。
   */
  function toggleFull() {
    var order = ['auto', 'landscape', 'portrait'];
    orientMode = order[(order.indexOf(orientMode) + 1) % order.length];
    var label = { auto: '自动（按视频）', landscape: '强制横屏', portrait: '强制竖屏' }[orientMode];

    // applyOrientation 内部会：auto 按视频比例、landscape/portrait 强制
    applyOrientation();
    try { localStorage.setItem('bcm.orient', orientMode); } catch (e) { }
    showToast('屏幕方向：' + label);
    setTimeout(syncStage, 400);
    setTimeout(syncStage, 900);
    setTimeout(refreshFit, 1000);
  }

  async function requestWakeLock() {
    try {
      if (!('wakeLock' in navigator) || document.hidden) return;
      if (wakeLock) return;
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', function () { wakeLock = null; });
    } catch (e) { /* 不支持就算了 */ }
  }

  function releaseWakeLock() {
    try { if (wakeLock) { wakeLock.release(); wakeLock = null; } } catch (e) { /* ignore */ }
  }

  /** 把状态同步给原生前台服务：通知栏 / 锁屏 / 耳机键都靠它 */
  function pushNativeState() {
    if (!g.BiliNative || !g.BiliNative.mediaState || !cur) return;
    try {
      var d = el.video.duration || el.audio.duration || 0;
      var pos = bgMode ? (el.audio.currentTime || 0) : (el.video.currentTime || 0);
      g.BiliNative.mediaState(JSON.stringify({
        title: cur.subTitle && cur.groupTitle === cur.title ? cur.subTitle : cur.title,
        subtitle: cur.owner || cur.groupTitle || '',
        playing: isPlayingNow(),
        duration: Math.round(d * 1000),
        position: Math.round(pos * 1000)
      }));
    } catch (e) { /* ignore */ }
  }

  /** 原生侧（通知栏 / 耳机 / 蓝牙 / 锁屏）发来的命令 */
  g.__onMediaCommand = function (cmd) {
    if (!isOpen || !cur) return;
    cmd = String(cmd || '');
    if (cmd === 'play') {
      if (bgMode) {
        var pa = el.audio.play();
        if (pa && pa.catch) pa.catch(function () {});
      } else {
        play();
      }
    } else if (cmd === 'pause') {
      pauseExternal();
    } else if (cmd === 'duck') {
      setDuck(true);
    } else if (cmd === 'unduck') {
      setDuck(false);
    } else if (cmd === 'next') {
      next();
    } else if (cmd === 'prev') {
      prev();
    } else if (cmd === 'close') {
      close();
    } else if (cmd.indexOf('seek:') === 0) {
      var ms = Number(cmd.slice(5));
      if (isFinite(ms)) seekTo(ms / 1000);
    }
    pushNativeState();
  };

  function setMediaSession(item) {
    try {
      if (!('mediaSession' in navigator)) return;
      navigator.mediaSession.metadata = new MediaMetadata({
        title: item.subTitle ? item.title + ' · ' + item.subTitle : item.title,
        artist: item.owner || 'B站缓存',
        album: item.groupTitle || '缓存管家'
      });
      navigator.mediaSession.setActionHandler('play', play);
      navigator.mediaSession.setActionHandler('pause', function () { el.video.pause(); });
      navigator.mediaSession.setActionHandler('seekbackward', function () { seekBy(-10); });
      navigator.mediaSession.setActionHandler('seekforward', function () { seekBy(10); });
      navigator.mediaSession.setActionHandler('seekto', function (d) {
        if (d && typeof d.seekTime === 'number') seekTo(d.seekTime);
      });
      navigator.mediaSession.setActionHandler('nexttrack', next);
      navigator.mediaSession.setActionHandler('previoustrack', prev);
    } catch (e) { /* ignore */ }
    pushNativeState();
  }

  var api = {
    open: open,
    close: close,
    isOpen: function () { return isOpen; },
    currentId: function () { return cur ? cur.id : null; },
    seekTo: seekTo,
    // 供自动化测试驱动同步逻辑，业务代码不用
    _syncStep: syncStep,
    _resetSync: function () {
      RESYNC_COOLDOWN = 0;
      NUDGE_SINCE = 0;
      stallSince = 0;
      stallPaused = false;
      SEEK_HOLD = 0;
      lastV = 0;
    },
    _rate: function () { return rate; },
    _timer: function () {
      return { active: timerDeadline > 0, leftMs: timerDeadline ? Math.max(0, timerDeadline - Date.now()) : 0 };
    },
    _setTimerSec: setTimerSec,
    timer: function () {
      return { active: timerDeadline > 0, leftMs: timerDeadline ? Math.max(0, timerDeadline - Date.now()) : 0 };
    },
    setTimerSec: setTimerSec,
    clearTimer: function () { clearTimer(); },
    // 弹幕设置（测试/诊断用）
    _dm: function () {
      return { area: layer.area, opacity: layer.opacity, scale: layer.scale, enabled: layer.enabled };
    },
    // 丢帧统计：内核说硬解，但帧到底丢没丢，这里最诚实
    _quality: function () {
      try {
        if (!el.video || !el.video.getVideoPlaybackQuality) return null;
        var q = el.video.getVideoPlaybackQuality();
        return {
          dropped: q.droppedVideoFrames || 0,
          total: q.totalVideoFrames || 0,
          corrupted: q.corruptedFrameCount || 0,
          playing: !el.video.paused,
          t: el.video.currentTime
        };
      } catch (e) { return null; }
    }
  };

  g.Player = { init: init };
})(window);
