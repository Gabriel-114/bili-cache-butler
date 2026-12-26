/*!
 * 停云 · 主界面
 */
(function (g) {
  'use strict';

  var F = g.BiliParser;
  var $ = function (id) { return document.getElementById(id); };
  // 跑在 Android 壳里时，由 Java 侧注入 BiliNative 桥
  var NATIVE = typeof window.BiliNative !== 'undefined';

  var S = {
    items: [],
    marks: Object.create(null),
    progress: Object.create(null),
    files: Object.create(null),
    coverUrls: Object.create(null),
    q: '',
    status: 'all',
    groupBy: 'collection',
    sort: 'order',
    selectMode: false,
    daily: {},
    renderLimit: 80,
    scanCache: {},
    meta: {},
    sessions: [],
    sel: Object.create(null),
    collapsed: Object.create(null),
    rootName: '',
    scannedAt: 0,
    demo: false,
    scanning: false,
    hasHandle: false,
    lastLongPress: 0,
    aiRunning: false,
    permAsked: false,
    pendingRoot: '',
    reportRoot: '',
    tab: 'list',
    watch: {}
  };

  var byId = Object.create(null);
  var player = null;
  var deferredPrompt = null;
  var detailId = null;
  var EMPTY = {};

  var STATUS = [
    { k: 'all', label: '全部' },
    { k: 'star', label: '收藏' },
    { k: 'todo', label: '待看' },
    { k: 'doing', label: '看了一半' },
    { k: 'done', label: '已看完' },
    { k: 'incomplete', label: '未完成' },
    { k: 'danmaku', label: '有弹幕' }
  ];

  /* ================= 启动 ================= */

  /** 顶栏计时胶囊：激活时显示剩余时间，不依赖播放器是否打开 */
  var globalTimerTick = 0;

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

  function timerState() {
    try { return (player && player.timer) ? player.timer() : null; } catch (e) { return null; }
  }

  function paintGlobalTimer() {
    var chip = $('tbTimer');
    if (!chip) return;
    var st = timerState();
    var on = !!(st && st.active);
    chip.classList.toggle('on', on);
    chip.setAttribute('aria-label', on ? '定时关闭中，点击修改或取消' : '定时关闭');
    var txt = $('tbTimerText');
    if (txt) txt.textContent = on ? '定时 ' + timerBtnText(st.leftMs) : '';
    var left = $('timerLeft');
    if (on && left) left.textContent = fmtTimerLeft(st.leftMs);
    if (!on) {
      if (globalTimerTick) { clearInterval(globalTimerTick); globalTimerTick = 0; }
      return;
    }
    if (!globalTimerTick) globalTimerTick = setInterval(paintGlobalTimer, 1000);
  }

  /* ---------- 定时关闭面板（全局底部弹层，播放器外也能设：先定时再去看） ---------- */

  var TIMER_PRESETS = [10, 20, 30, 45, 60, 90];

  function timerSheetHTML() {
    var st = timerState();
    var on = !!(st && st.active);
    var h = '<div class="pl-sheet-hd"><div><b>定时关闭</b><span>先定好时间再去看视频：全局计时，到点自动退出播放并清掉后台</span></div>' +
      '<button class="pl-sheet-x" data-timerclose aria-label="关闭">×</button></div>';

    if (on) {
      h += '<div class="pl-timer-now"><span>剩余</span><b id="timerLeft">' +
        esc(fmtTimerLeft(st.leftMs)) + '</b>' +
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
      '<p class="pl-set-note">从现在起按时间算，换集、连播、暂停、退出播放器都不会重置；不播放时到点也会自动取消并提示。</p>';
    return h;
  }

  function renderTimerSheet() {
    var box = $('timerSheet');
    if (box) box.innerHTML = timerSheetHTML();
  }

  function openTimerSheet() {
    var w = $('timerWrap');
    if (!w) return;
    renderTimerSheet();
    w.hidden = false;
  }

  function closeTimerSheet() {
    var w = $('timerWrap');
    if (w) w.hidden = true;
  }

  function boot() {
    applyTheme(loadPrefs().theme || 'auto');
    loadDaily();
    loadSessions();
    loadMeta();
    bind();

    player = g.Player.init({
      resolve: resolveMedia,
      store: {
        get: function (id) { return g.DB.get('progress', id); },
        put: function (rec) {
          S.progress[rec.id] = { pos: rec.pos, dur: rec.dur, at: rec.at, finished: rec.finished };
          return g.DB.put('progress', rec);
        }
      },
      onProgress: function (id, pos, dur, finished) {
        S.progress[id] = { pos: pos, dur: dur, finished: finished, at: Date.now() };
      },
      onWatch: function (id, ms, playInc) { onWatch(id, ms, playInc); },
      onSession: function (id, ms, count) { onSession(id, ms, count); },
      onClose: function (id, reason) {
        render();
        // 定时到点自动退出：播放器关掉后给个可见提示
        if (reason === 'timer') toast('定时结束，已退出播放');
      },
      // 定时是全局的：状态变化时刷新顶栏倒计时 / 已打开的定时面板
      onTimerChange: function () {
        paintGlobalTimer();
        if ($('timerWrap') && !$('timerWrap').hidden) renderTimerSheet();
      },
      toast: toast,
      // 播放器内的「当前分组」面板：同组优先，没有同组就退到同 UP 主
      groupOf: function (item) {
        if (!item) return [];
        var list = S.items.filter(function (x) { return x.groupKey && x.groupKey === item.groupKey; });
        if (list.length < 2 && item.owner) {
          list = S.items.filter(function (x) { return x.owner && x.owner === item.owner; });
        }
        return list.slice().sort(function (a, b) {
          return (a.orderIndex || 0) - (b.orderIndex || 0);
        });
      },
      progressOf: function (id) { return S.progress[id] || null; }
    });

    paintGlobalTimer();

    g.DB.init().then(function () {
      return Promise.all([g.DB.all('marks'), g.DB.all('progress'),
                          g.DB.get('kv', 'items'), g.DB.get('kv', 'scancache')]);
    }).then(function (res) {
      (res[0] || []).forEach(function (m) { S.marks[m.id] = m; });
      (res[1] || []).forEach(function (p) { S.progress[p.id] = p; });
      if (res[3] && res[3].v && typeof res[3].v === 'object') S.scanCache = res[3].v;
      var snap = res[2];
      if (snap && snap.v && snap.v.items && snap.v.items.length) {
        S.items = snap.v.items;
        S.rootName = snap.v.rootName || '';
        S.scannedAt = snap.v.scannedAt || 0;
        S.demo = !!snap.v.demo;
        S.files = restoreMedia(snap.v.media);
        S.items.forEach(function (it) { byId[it.id] = it; });
      }
      render();
      if (NATIVE) {
        // 直接用上次的目录静默刷新；读不到就保留快照，不打扰
        setTimeout(function () { nativeScan(null, S.items.length > 0); }, 150);
      }
    }).catch(function () { render(); });

    g.DB.get('kv', 'dir').then(function (rec) {
      if (rec && rec.v) {
        S.hasHandle = true;
        $('btnResume').hidden = false;
      }
    }).catch(function () {});

    if (!NATIVE && 'serviceWorker' in navigator && location.protocol !== 'file:') {
      navigator.serviceWorker.register('sw.js').catch(function () {});
    }
    window.addEventListener('beforeinstallprompt', function (e) {
      e.preventDefault();
      deferredPrompt = e;
    });
    window.addEventListener('resize', measureTopbar);
    if (NATIVE) setupNative();

    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(measureTopbar);
    }
  }

  /* ================= 事件 ================= */

  function bind() {
    $('btnSearch').addEventListener('click', toggleSearch);

    // 顶栏定时入口：打开全局定时面板（播放器外即可先定时，再去看视频）
    var tbTimer = $('tbTimer');
    if (tbTimer) tbTimer.addEventListener('click', openTimerSheet);

    var timerWrap = $('timerWrap');
    if (timerWrap) {
      timerWrap.addEventListener('click', function (e) {
        if (e.target.closest('[data-close]') || e.target.closest('[data-timerclose]')) { closeTimerSheet(); return; }
        if (e.target.closest('[data-timercancel]')) {
          if (player && player.clearTimer) player.clearTimer();
          renderTimerSheet();
          return;
        }
        if (e.target.closest('[data-timerset]')) {
          var inp = $('timerMin');
          var min = Math.round(Number(inp ? inp.value : 0));
          if (!isFinite(min) || min < 1 || min > 1440) { toast('请输入 1~1440 分钟'); return; }
          if (player && player.setTimerSec) player.setTimerSec(min * 60);
          renderTimerSheet();
          return;
        }
        var tchip = e.target.closest('.pl-chip');
        if (tchip && tchip.hasAttribute('data-timer')) {
          var tm = parseInt(tchip.getAttribute('data-timer'), 10) || 0;
          if (player && player.setTimerSec) player.setTimerSec(tm * 60);
          closeTimerSheet();
          toast('定时 ' + tm + ' 分钟后关闭');
        }
      });
    }

    // 推荐卡片：点开详情
    var recPage = $('pageRec');
    if (recPage) {
      recPage.addEventListener('click', function (e) {
        var ai = e.target.closest('[data-act="airec"]');
        if (ai) { openAiRec(); return; }
        var card = e.target.closest('.rec-card, .rec-big');
        if (card) openDetail(card.dataset.recid);
      });
    }
    var aiRecWrap = $('aiRecWrap');
    if (aiRecWrap) {
      aiRecWrap.addEventListener('click', function (e) {
        if (e.target.closest('[data-close]')) { aiRecWrap.hidden = true; return; }
        var btn = e.target.closest('[data-act]');
        if (btn) onAiRecClick(btn.getAttribute('data-act'), btn);
      });
    }
    $('searchInput').addEventListener('input', debounce(function (e) {
      S.q = e.target.value;
      renderList();
    }, 140));
    $('searchClear').addEventListener('click', function () {
      $('searchInput').value = '';
      S.q = '';
      renderList();
    });

    $('chips').addEventListener('click', function (e) {
      var chip = e.target.closest('.chip');
      if (!chip) return;
      S.status = chip.dataset.k;
      renderChips();
      renderList();
    });

    $('selGroup').addEventListener('change', function () {
      S.groupBy = this.value;
      savePrefs();
      renderList();
    });
    $('selSort').addEventListener('change', function () {
      S.sort = this.value;
      savePrefs();
      renderList();
    });

    $('btnSelect').addEventListener('click', function () {
      if (S.selectMode) exitSelect(); else enterSelect(null);
    });
    var tabs = document.querySelectorAll('#tabbar button[data-tab]');
    for (var ti = 0; ti < tabs.length; ti++) {
      (function (btn) {
        btn.addEventListener('click', function () {
          switchTab(btn.getAttribute('data-tab'));
        });
      })(tabs[ti]);
    }
    // AI 跑批时点提示可取消
    $('toast').addEventListener('click', function () {
      if (S.aiRunning) { S.aiAbort = true; toast('正在取消…', true); }
    });
    $('btnPick').addEventListener('click', pickFolder);
    $('btnDemo').addEventListener('click', loadDemo);
    $('btnResume').addEventListener('click', resumeHandle);

    $('list').addEventListener('click', onListClick);
    bindLongPress();

    $('dirInput').addEventListener('change', function () {
      var raw = Array.prototype.slice.call(this.files || []).map(function (f) {
        return { path: f.webkitRelativePath || f.name, name: f.name, size: f.size, file: f };
      });
      this.value = '';
      if (!raw.length) return;
      var root = raw[0].path.indexOf('/') > 0 ? raw[0].path.split('/')[0] : '';
      ingest(raw, root, false);
    });

    // 面板关闭
    $('detailWrap').addEventListener('click', function (e) {
      if (e.target.closest('[data-close]')) $('detailWrap').hidden = true;
    });

    $('detailSheet').addEventListener('click', onDetailClick);
    $('pageMore').addEventListener('click', onMenuClick);
    ['pageDir', 'pageAi', 'pageStats'].forEach(function (id) {
      var el = $(id);
      if (el) el.addEventListener('click', onPageClick);
    });
    // 统计页：自动 / 手动生成报告开关
    var statsEl = $('pageStats');
    if (statsEl) {
      statsEl.addEventListener('change', function (e) {
        if (e.target && e.target.id === 'reportAuto') {
          reportAuto = !!e.target.checked;
          saveReports();
          if (S.tab === 'stats') paintReportPanel();
          toast(reportAuto ? '已开启自动生成报告' : '已切换为手动生成');
          maybeAutoReport();
        }
      });
    }
    bindStory();

    $('selbar').addEventListener('click', function (e) {
      var btn = e.target.closest('button');
      if (!btn) {
        if (e.target.closest('.selbar-info')) toggleSelectAll();
        return;
      }
      batchAction(btn.dataset.act);
    });

    // 拖拽导入（桌面端）
    ['dragover', 'drop'].forEach(function (ev) {
      document.addEventListener(ev, function (e) {
        e.preventDefault();
        if (ev !== 'drop') return;
        var items = e.dataTransfer && e.dataTransfer.items;
        if (!items || !items.length) return;
        var entry = items[0].webkitGetAsEntry && items[0].webkitGetAsEntry();
        if (entry && entry.isDirectory) readEntryDir(entry);
      });
    });

    if (window.ResizeObserver) {
      new ResizeObserver(measureTopbar).observe($('topbar'));
    }
  }

  function debounce(fn, ms) {
    var t = 0;
    return function (a) {
      clearTimeout(t);
      t = setTimeout(function () { fn(a); }, ms);
    };
  }

  function toggleSearch() {
    var box = $('searchBox');
    box.hidden = !box.hidden;
    $('btnSearch').classList.toggle('on', !box.hidden);
    if (!box.hidden) $('searchInput').focus();
    setTimeout(measureTopbar, 60);
  }

  function measureTopbar() {
    var h = $('topbar').offsetHeight;
    document.documentElement.style.setProperty('--top-h', h + 'px');
  }

  /* ================= 列表事件 ================= */

  function onListClick(e) {
    if (Date.now() - S.lastLongPress < 700) return; // 长按后忽略随之而来的 click
    var hd = e.target.closest('.group-hd');
    if (hd) {
      toggleCollapse(hd.parentNode.dataset.key);
      return;
    }
    var itemEl = e.target.closest('.item');
    if (!itemEl) return;
    var id = itemEl.dataset.id;
    if (S.selectMode) { toggleSel(id); return; }
    openDetail(id);
  }

  function bindLongPress() {
    var timer = 0, sx = 0, sy = 0, target = null;
    var list = $('list');

    list.addEventListener('pointerdown', function (e) {
      if (S.selectMode || e.button > 0) return;
      var itemEl = e.target.closest('.item');
      if (!itemEl) return;
      target = itemEl.dataset.id;
      sx = e.clientX; sy = e.clientY;
      timer = setTimeout(function () {
        if (navigator.vibrate) navigator.vibrate(12);
        S.lastLongPress = Date.now();
        enterSelect(target);
        timer = 0;
      }, 460);
    }, { passive: true });

    list.addEventListener('pointermove', function (e) {
      if (!timer) return;
      if (Math.abs(e.clientX - sx) > 8 || Math.abs(e.clientY - sy) > 8) {
        clearTimeout(timer); timer = 0;
      }
    }, { passive: true });

    ['pointerup', 'pointercancel', 'pointerleave'].forEach(function (ev) {
      list.addEventListener(ev, function () {
        if (timer) { clearTimeout(timer); timer = 0; }
      }, { passive: true });
    });

    list.addEventListener('contextmenu', function (e) {
      if (S.selectMode) e.preventDefault();
    });
  }

  function toggleCollapse(key) {
    if (!key) return;
    S.collapsed[key] = !S.collapsed[key];
    savePrefs();
    var el = document.querySelector('.group[data-key="' + cssEscape(key) + '"]');
    if (el) el.classList.toggle('collapsed', !!S.collapsed[key]);
  }

  function cssEscape(s) {
    return String(s).replace(/["\\]/g, '\\$&');
  }

  /* ================= 渲染 ================= */

  function render() {
    var has = S.items.length > 0;
    $('empty').hidden = has;
    $('overview').hidden = !has;
    $('toolbar').hidden = !has;
    $('listEnd').hidden = !has;
    if (!has) {
      $('list').innerHTML = '';
      renderChips();
      measureTopbar();
      return;
    }
    $('selGroup').value = S.groupBy;
    $('selSort').value = S.sort;
    renderChips();
    renderOverview();
    renderList();
    measureTopbar();
  }

  function renderOverview() {
    var st = F.statsOf(S.items);
    var okCount = st.count - st.incomplete;
    var pct = st.count ? (okCount / st.count) * 100 : 0;
    var footRight = S.scannedAt ? F.formatRelative(S.scannedAt) + '扫描' : '尚未扫描';

    var note = '';
    if (!S.demo && !Object.keys(S.files).length) {
      note = '<div class="ov-note">列表来自上次扫描；播放前需要重新授权文件访问。' +
             '<button data-rescan>' + (S.hasHandle ? '恢复上次目录' : (NATIVE ? '重新扫描' : '重新选择目录')) + '</button></div>';
    } else if (S.demo) {
      note = '<div class="ov-note demo">演示数据，不含真实缓存文件。' +
             '<button data-real>导入我的缓存</button></div>';
    }

    $('overview').innerHTML =
      '<div class="ov-deco" aria-hidden="true"></div>' +
      '<div class="ov-stats">' +
        stat(st.count, '个视频') +
        stat(F.formatBytes(st.bytes), '占用空间') +
        stat(fmtHours(st.duration), '总时长', 1) +
        stat(st.groups, '个分组') +
      '</div>' +
      '<div class="ov-bar">' +
        '<i class="ok" style="width:' + pct.toFixed(1) + '%"></i>' +
        '<i class="warn" style="width:' + (100 - pct).toFixed(1) + '%"></i>' +
      '</div>' +
      '<div class="ov-foot">' +
        '<span class="path" title="' + esc(S.rootName) + '">' + esc(shortPath(S.rootName) || '缓存目录') + '</span>' +
        '<span>' + (st.incomplete ? '<b style="color:var(--warn)">' + st.incomplete + ' 个未完成</b> · ' : '') +
          (S.lastNewCount ? '<b style="color:var(--ok)">+' + S.lastNewCount + ' 新增</b> · ' : '') +
          esc(footRight) + '</span>' +
      '</div>' + note;

    var btn = $('overview').querySelector('[data-rescan]');
    if (btn) btn.addEventListener('click', S.hasHandle ? resumeHandle : pickFolder);
    var btn2 = $('overview').querySelector('[data-real]');
    if (btn2) btn2.addEventListener('click', pickFolder);
  }

  /** 路径太长只显示末两段，标题上仍可看全 */
  function shortPath(p) {
    if (!p) return '';
    var parts = String(p).split('/').filter(Boolean);
    if (parts.length <= 2) return p;
    return '…/' + parts.slice(-2).join('/');
  }

  function stat(v, label, compact) {
    var value = String(v);
    if (compact) {
      // 大数字 + 小单位，避免「4.7 小时」这种长串把格子撑破
      var m = value.match(/^([\d.]+)\s*(.*)$/);
      if (m && m[2]) {
        return '<div class="ov-stat"><b>' + esc(m[1]) + '<small>' + esc(m[2]) + '</small></b><span>' + label + '</span></div>';
      }
    }
    return '<div class="ov-stat"><b>' + esc(value) + '</b><span>' + label + '</span></div>';
  }

  /** 精细时长：12 分 30 秒 / 1 小时 8 分 */
  function fmtDur(ms) {
    ms = Math.max(0, ms || 0);
    var sec = Math.round(ms / 1000);
    if (sec < 60) return sec + ' 秒';
    var m = Math.floor(sec / 60), ss = sec % 60;
    if (m < 60) return m + ' 分' + (ss ? ' ' + ss + ' 秒' : '');
    var h = Math.floor(m / 60), mm = m % 60;
    return h + ' 小时' + (mm ? ' ' + mm + ' 分' : '');
  }

  function fmtHours(ms) {
    ms = Math.max(0, ms || 0);
    var h = ms / 3600000;
    if (h >= 1) return (h >= 10 ? Math.round(h) : h.toFixed(1)) + ' 小时';
    if (ms < 60000) return Math.round(ms / 1000) + ' 秒';   // 短时长别显示 0 分钟
    return Math.round(ms / 60000) + ' 分钟';
  }

  function renderChips() {
    if (!S.items.length) { $('chips').innerHTML = ''; return; }
    var counts = Object.create(null);
    for (var i = 0; i < STATUS.length; i++) counts[STATUS[i].k] = 0;
    counts.all = S.items.length;
    for (var j = 0; j < S.items.length; j++) {
      var it = S.items[j];
      var mk = S.marks[it.id] || EMPTY;
      var pr = S.progress[it.id];
      if (mk.star) counts.star++;
      if (mk.todo) counts.todo++;
      if (pr && pr.pos > 5 && !pr.finished) counts.doing++;
      if (mk.done || (pr && pr.finished)) counts.done++;
      if (!it.complete) counts.incomplete++;
      if (it.hasDanmaku) counts.danmaku++;
    }
    var html = '';
    for (var k = 0; k < STATUS.length; k++) {
      var s = STATUS[k];
      var n = counts[s.k];
      if (!n && s.k !== 'all' && s.k !== 'star' && s.k !== 'todo') continue;
      html += '<button class="chip' + (S.status === s.k ? ' on' : '') + '" data-k="' + s.k + '">' +
              s.label + '<span class="n">' + n + '</span></button>';
    }
    $('chips').innerHTML = html;
  }

  function filtered() {
    var q = S.q.trim().toLowerCase();
    var out = [];
    for (var i = 0; i < S.items.length; i++) {
      var it = S.items[i];
      if (!matchesStatus(it)) continue;
      if (q) {
        var mk = S.marks[it.id] || EMPTY;
        var hay = (it.title + ' ' + it.subTitle + ' ' + it.owner + ' ' + it.bvid + ' ' +
                   (it.groupTitle || '') + ' ' + (mk.group || '') + ' ' +
                   (mk.tags || []).join(' ')).toLowerCase();
        if (hay.indexOf(q) < 0) continue;
      }
      out.push(it);
    }
    return out;
  }

  function matchesStatus(it) {
    var mk = S.marks[it.id] || EMPTY;
    var pr = S.progress[it.id];
    switch (S.status) {
      case 'star': return !!mk.star;
      case 'todo': return !!mk.todo;
      case 'doing': return !!(pr && pr.pos > 5 && !pr.finished);
      case 'done': return !!(mk.done || (pr && pr.finished));
      case 'incomplete': return !it.complete;
      case 'danmaku': return !!it.hasDanmaku;
      default: return true;
    }
  }

  function groupPreserve(items, keyFn, titleFn) {
    var map = Object.create(null), order = [];
    for (var i = 0; i < items.length; i++) {
      var it = items[i], k = keyFn(it);
      if (!map[k]) {
        map[k] = { key: k, title: titleFn(it), items: [], newest: 0, bytes: 0, count: 0 };
        order.push(k);
      }
      map[k].items.push(it);
      map[k].bytes += it.bytes || 0;
      map[k].newest = Math.max(map[k].newest, it.addedAt || 0);
      map[k].count++;
    }
    return order.map(function (k) { return map[k]; });
  }

  /* ---- 组内排序：先认名字里的索引，再退到 AI 顺序 / 发布顺序 ---- */

  var CN_NUM = { '零': 0, '一': 1, '二': 2, '两': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9 };

  function toNum(s) {
    if (!s) return null;
    if (/^\d+$/.test(s)) return parseInt(s, 10);
    var m = /^([一二两三四五六七八九])?十([一二三四五六七八九十])?$/.exec(s);
    if (m) return (m[1] ? CN_NUM[m[1]] : 1) * 10 + (m[2] ? (CN_NUM[m[2]] || 10) : 0);
    if (s.length === 1 && CN_NUM[s] != null) return CN_NUM[s];
    if (s.length === 2 && CN_NUM[s[0]] != null && CN_NUM[s[1]] != null) return CN_NUM[s[0]] * 10 + CN_NUM[s[1]];
    return null;
  }

  var INTRO_RE = /(前言|序章|序幕|序言|开篇|引言|导言|介绍|说明|预告|概览|目录|大纲|导读|总集篇|intro|preface|prologue|preview|overview)/i;

  /** 从「集名 + 标题」里找索引：第3集 / 01 xxx / P12 / EP02 / #7 / 三、…，找不到返回 null */
  function titleKey(it) {
    var t = ((it.subTitle || '') + ' ' + (it.title || '')).trim();
    var m;
    if ((m = /第\s*([0-9]{1,3}|[一二两三四五六七八九十]{1,3})\s*[集话期讲章回课节篇天夜部辑]/.exec(t)))
      return toNum(m[1]);
    if ((m = /第\s*([0-9]{1,3}|[一二两三四五六七八九十]{1,3})\s*[、，,.．:：]/.exec(t)))
      return toNum(m[1]);
    if ((m = /^\s*[（(【\[]?\s*([0-9]{1,3})(?![0-9])/.exec(t)))
      return parseInt(m[1], 10);
    if ((m = /(?:^|[^a-z])(?:ep|e|p|part|lesson|lec|no)\.?\s*([0-9]{1,3})(?![0-9])/i.exec(t)))
      return parseInt(m[1], 10);
    if ((m = /#\s*([0-9]{1,3})(?![0-9])/.exec(t)))
      return parseInt(m[1], 10);
    if ((m = /[（(\-–_ ]\s*([0-9]{1,3})\s*[）)]?\s*$/.exec(t)))
      return parseInt(m[1], 10);
    if ((m = /^\s*([一二两三四五六七八九十]{1,3})\s*[、，,.．:：]/.exec(t)))
      return toNum(m[1]);
    return null;
  }

  /** AI 归类时给出的组内序号 */
  function gseqOf(it) {
    var mk = S.marks[it.id];
    return (mk && typeof mk.gseq === 'number') ? mk.gseq : null;
  }

  function byFallback(a, b) {
    if (a.groupKey && a.groupKey === b.groupKey) {
      var d = (a.orderIndex || 0) - (b.orderIndex || 0);
      if (d) return d;
    }
    return (a.addedAt || 0) - (b.addedAt || 0);
  }

  function seqOf(x) {
    var g = gseqOf(x);
    return g == null ? null : g;
  }

  /**
   * 组内排序（自定义 / AI 分组用）
   * 1) 名字里有索引（第3集 / EP02 / P12 / 03、xxx / #7）→ 以索引为主序
   * 2) 没索引的：AI 给过顺序就按它插到索引序列的对应位置（AI 负责"逻辑顺序"，比如历史年代）
   *    没有 AI 顺序时，前言/序章类放最前，其余放最后
   * 3) 整组都没有可用索引 → 用 AI 顺序 → 再退到同合集发布顺序 / 下载时间
   * 任何情况下都不拿「标题里出现的裸数字」当序号（1984、C++11、Python3 不算）
   */
  function sortGroupItems(items) {
    var keyed = [], rest = [];
    items.forEach(function (x) {
      var k = titleKey(x);
      if (k != null && isFinite(k)) keyed.push({ it: x, k: k });
      else rest.push(x);
    });

    var distinct = {};
    keyed.forEach(function (x) { distinct[x.k] = 1; });
    var useIndex = keyed.length >= 2 && Object.keys(distinct).length >= 2;

    if (useIndex) {
      keyed.sort(function (a, b) {
        if (a.k !== b.k) return a.k - b.k;
        var sa = seqOf(a.it), sb = seqOf(b.it);
        if (sa != null && sb != null && sa !== sb) return sa - sb;
        return byFallback(a.it, b.it);
      });
      var base = keyed.map(function (x) { return x.it; });

      var withSeq = rest.filter(function (x) { return seqOf(x) != null; });
      if (withSeq.length) {
        // 有 AI 顺序：按 gseq 逐个插入，插到第一个 gseq 更大的元素前面
        withSeq.sort(function (a, b) { return seqOf(a) - seqOf(b); });
        withSeq.forEach(function (p) {
          var ps = seqOf(p);
          var at = base.length;
          for (var i = 0; i < base.length; i++) {
            var qs = seqOf(base[i]);
            if (qs != null && qs > ps) { at = i; break; }
          }
          base.splice(at, 0, p);
        });
      }
      var noSeq = rest.filter(function (x) { return seqOf(x) == null; });
      var intro = [], plain = [];
      noSeq.forEach(function (x) {
        (INTRO_RE.test((x.subTitle || '') + ' ' + (x.title || '')) ? intro : plain).push(x);
      });
      intro.sort(byFallback);
      plain.sort(byFallback);
      return intro.concat(base, plain);
    }

    var hasSeq = items.some(function (x) { return seqOf(x) != null; });
    if (hasSeq) {
      return items.slice().sort(function (a, b) {
        var ga = seqOf(a), gb = seqOf(b);
        if (ga == null) ga = 1e9;
        if (gb == null) gb = 1e9;
        return ga - gb;
      });
    }
    return items.slice().sort(byFallback);
  }

  /** 合集内排序：发布顺序优先，缺发布顺序时看名字里的索引，最后才按标题自然序 */
  function byEpisodeOrder(a, b) {
    var oa = a.orderIndex || 0, ob = b.orderIndex || 0;
    if (oa && ob && oa !== ob) return oa - ob;
    var ka = titleKey(a), kb = titleKey(b);
    if (ka != null && kb != null && ka !== kb) return ka - kb;
    if (ka != null && kb == null) return -1;
    if (ka == null && kb != null) return 1;
    if (oa !== ob) return oa - ob;
    var ta = (a.title || '') + ' ' + (a.subTitle || '');
    var tb = (b.title || '') + ' ' + (b.subTitle || '');
    try { return ta.localeCompare(tb, 'zh-Hans-CN', { numeric: true }); }
    catch (e) { return ta < tb ? -1 : ta > tb ? 1 : 0; }
  }

  function buildView(items) {
    var mode = S.groupBy;

    if (mode === 'none') {
      return [{
        key: 'all', title: '', items: items, count: items.length,
        bytes: F.statsOf(items).bytes, synthetic: true
      }];
    }

    var groups;
    if (mode === 'custom') {
      var withG = [], noG = [];
      items.forEach(function (it) {
        (customGroupOf(it) ? withG : noG).push(it);
      });
      groups = groupPreserve(withG,
        function (it) { return 'cg:' + customGroupOf(it); },
        function (it) { return customGroupOf(it); });
      groups.forEach(function (gr) { gr.items = sortGroupItems(gr.items); });
      noG = sortGroupItems(noG);
      groups.sort(function (a, b) { return (b.count - a.count) || a.title.localeCompare(b.title, 'zh'); });
      if (noG.length) {
        groups.push({
          key: '__nog', title: '未分组（' + noG.length + '）', items: noG,
          count: noG.length, bytes: noG.reduce(function (n, x) { return n + (x.bytes || 0); }, 0),
          synthetic: true
        });
      }
      return groups;
    }

    if (mode === 'collection') {
      var base = items;
      if (S.sort === 'order') base = items.slice().sort(byEpisodeOrder);
      groups = groupPreserve(base,
        function (it) { return 'g:' + (customGroupOf(it) || it.groupKey); },
        function (it) { return customGroupOf(it) || it.groupTitle || it.title; });
      groups.sort(function (a, b) { return (b.newest || 0) - (a.newest || 0); });
      var multi = [], singles = [];
      groups.forEach(function (gr) { (gr.count > 1 ? multi : singles).push(gr); });
      if (singles.length) {
        var flat = [];
        singles.forEach(function (gr) { flat = flat.concat(gr.items); });
        multi.push({
          key: '__single', title: '单集缓存', items: flat, count: flat.length,
          bytes: flat.reduce(function (s, x) { return s + (x.bytes || 0); }, 0),
          synthetic: true
        });
      }
      return multi;
    }

    if (mode === 'owner') {
      groups = groupPreserve(items,
        function (it) { return 'o:' + (it.ownerId || it.owner || '?'); },
        function (it) { return it.owner || '未知 UP 主'; });
      groups.sort(function (a, b) { return (b.count - a.count) || a.title.localeCompare(b.title, 'zh'); });
    } else if (mode === 'month') {
      groups = groupPreserve(items,
        function (it) { return 'm:' + F.monthKey(it.addedAt); },
        function (it) { return F.monthKey(it.addedAt); });
      groups.sort(function (a, b) { return b.title.localeCompare(a.title); });
    } else {
      groups = groupPreserve(items,
        function (it) { return 'q:' + it.quality; },
        function (it) { return it.qualityLabel; });
      groups.sort(function (a, b) {
        return F.qualityRank(b.items[0].quality) - F.qualityRank(a.items[0].quality);
      });
    }
    return groups;
  }

  function renderList() {
    var items = F.sortItems(filtered(), S.sort);
    if (!items.length) {
      $('list').innerHTML = '<div class="list-end">' +
        (S.q || S.status !== 'all' ? '没有符合条件的视频，换个筛选试试。' : '没有可显示的条目。') +
        '</div>';
      return;
    }
    var groups = buildView(items);
    var flat = [];
    for (var i = 0; i < groups.length; i++) {
      for (var k = 0; k < groups[i].items.length; k++) flat.push(groups[i].items[k].id);
    }
    S.viewOrder = flat;   // 播放队列用全量，不受分片影响

    // 分片渲染：一次只铺 80 条，滚到底自动追加。
    // 几千条时首屏只创建几十个节点，滚动也不卡。
    var sig = [S.q, S.status, S.sort, S.groupBy, items.length].join('|');
    if (S.renderSig !== sig) { S.renderSig = sig; S.renderLimit = 80; }
    var budget = S.renderLimit;
    var html = '';
    var shown = 0;
    for (var gi = 0; gi < groups.length && budget > 0; gi++) {
      var g = groups[gi];
      var part = g.items.slice(0, budget);
      html += groupHTML(g, part, g.items.length > part.length);
      budget -= part.length;
      shown += part.length;
    }
    if (shown < items.length) {
      html += '<div class="list-more" id="listMore">继续下滑加载 · 已显示 ' + shown + ' / ' + items.length + '</div>';
    }
    $('list').innerHTML = html;
    $('listEnd').textContent = '共 ' + items.length + ' 个视频' + (shown < items.length ? ' · 已显示 ' + shown : '');
    watchMore();
  }

  /** 滚到底自动追加下一片 */
  function watchMore() {
    var more = $('listMore');
    if (!more) return;
    if (more._io) { try { more._io.disconnect(); } catch (e) { } }
    if ('IntersectionObserver' in window) {
      var io = new IntersectionObserver(function (entries) {
        var hit = entries.some(function (x) { return x.isIntersecting; });
        if (!hit) return;
        io.disconnect();
        S.renderLimit += 80;
        renderList();
      }, { rootMargin: '400px 0px' });
      io.observe(more);
      more._io = io;
    }
  }

  function groupHTML(gr, subset, hasMore) {
    var collapsed = S.collapsed[gr.key] ? ' collapsed' : '';
    var head = '';
    if (!gr.synthetic || S.groupBy !== 'none') {
      if (gr.title) {
        head = '<header class="group-hd">' +
          '<span class="caret"><svg><use href="#i-chevron"/></svg></span>' +
          '<span class="g-title">' + esc(gr.title) + '</span>' +
          '<span class="g-meta">' + gr.count + ' 个 · ' + F.formatBytes(gr.bytes) + '</span>' +
        '</header>';
      }
    }
    var list = subset || gr.items;
    var body = '';
    for (var i = 0; i < list.length; i++) body += itemHTML(list[i]);
    if (hasMore) {
      body += '<div class="group-more">该组还有 ' + (gr.items.length - list.length) + ' 条，继续下滑</div>';
    }
    return '<section class="group' + collapsed + '" data-key="' + esc(gr.key) + '">' +
      head + '<div class="items">' + body + '</div></section>';
  }

  function itemHTML(it) {
    var mk = S.marks[it.id] || EMPTY;
    var pr = S.progress[it.id];
    var pct = (pr && pr.dur) ? Math.min(100, (pr.pos / pr.dur) * 100) : 0;
    var hue = hueFor(it.id);
    var selected = S.sel[it.id] ? ' selected' : '';

    var img = coverHTML(it, hue);

    // 番剧/多 P：标题与合集同名时，直接显示集名，避免和分组标题重复
    var mainTitle = it.title;
    var subLine = it.subTitle || '';
    if (subLine && it.groupTitle === it.title && S.groupBy !== 'none') {
      mainTitle = subLine;
      subLine = '';
    }
    var sub = subLine ? '<div class="sub">' + esc(subLine) + '</div>' : '';

    var parts = [];
    if (it.owner) parts.push('<span class="up">' + esc(it.owner) + '</span>');
    parts.push('<span>' + esc(it.qualityLabel) + '</span>');
    parts.push('<span>' + F.formatBytes(it.bytes) + '</span>');
    var meta = parts.join('<span class="sep">·</span>');
    if (!it.complete) meta += '<span class="tag warn">未完成</span>';
    if (it.hasDanmaku) meta += '<span class="tag gray">弹幕</span>';

    var tagHtml = '';
    if (mk.tags && mk.tags.length) {
      tagHtml = '<div class="tags">' + mk.tags.slice(0, 4).map(function (t) {
        return '<span class="tag">' + esc(t) + '</span>';
      }).join('') + '</div>';
    }

    var marks = '';
    if (mk.star) marks += '<span class="m star"><svg><use href="#i-star"/></svg></span>';
    if (mk.todo) marks += '<span class="m todo"><svg><use href="#i-clock"/></svg></span>';
    if (mk.done) marks += '<span class="m done"><svg><use href="#i-eye"/></svg></span>';

    return '<article class="item' + selected + '" data-id="' + esc(it.id) + '">' +
      '<div class="thumb" style="background:linear-gradient(135deg,hsl(' + hue + ' 62% var(--ph-l1)),hsl(' + hue + ' 52% var(--ph-l2)))">' +
        '<span class="ph" style="color:hsl(' + hue + ' 45% var(--ph-fg))">' + esc(firstChars(it.title)) + '</span>' +
        img +
        '<span class="qmark">' + esc(it.qualityLabel) + '</span>' +
        '<span class="dur">' + F.formatDuration(it.duration) + '</span>' +
        (pct > 1 ? '<div class="prog"><i style="width:' + pct.toFixed(1) + '%"></i></div>' : '') +
      '</div>' +
      '<div class="body">' +
        '<h3>' + esc(mainTitle) + '</h3>' + sub +
        '<div class="meta">' + meta + '</div>' +
        tagHtml +
      '</div>' +
      '<div class="aside">' + marks + '</div>' +
      '<span class="check"><svg><use href="#i-check"/></svg></span>' +
    '</article>';
  }

  function coverHTML(it, hue) {
    var url = coverUrl(it);
    if (!url) return '';
    return '<img src="' + esc(url) + '" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" ' +
           'onload="this.classList.add(\'ready\')" onerror="this.remove()">';
  }

  function coverUrl(it) {
    var mc = S.files[it.id];
    if (mc && mc.cover) {
      if (mc.cover.url) return mc.cover.url;
      if (!S.coverUrls[it.id]) {
        try { S.coverUrls[it.id] = URL.createObjectURL(mc.cover.slice(0, mc.cover.size, 'image/jpeg')); }
        catch (e) { return ''; }
      }
      return S.coverUrls[it.id];
    }
    if (it.cover && navigator.onLine !== false && /^https?:\/\//.test(it.cover)) {
      return it.cover.replace(/^http:/, 'https:');
    }
    return '';
  }

  function hueFor(id) {
    var h = 0;
    for (var i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) % 360;
    return h;
  }

  function firstChars(s) {
    s = String(s || '').replace(/[《》【】\[\]（）()\s]/g, '');
    return s.slice(0, 1) || '视';
  }

  function clipPath(p) {
    p = String(p || '');
    return p.length > 26 ? '…' + p.slice(-25) : p;
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /* ================= 详情 ================= */

  function openDetail(id) {
    var it = byId[id];
    if (!it) return;
    detailId = id;
    var mk = S.marks[id] || EMPTY;
    var pr = S.progress[id];
    var hue = hueFor(id);
    var url = coverUrl(it);

    var badges = [];
    badges.push('<span class="badge brand">' + esc(it.qualityLabel) + '</span>');
    badges.push('<span class="badge">' + F.formatBytes(it.bytes) + '</span>');
    badges.push('<span class="badge">' + F.formatDuration(it.duration) + '</span>');
    if (it.complete) badges.push('<span class="badge ok">缓存完整</span>');
    else badges.push('<span class="badge warn">未下载完整</span>');
    if (pr && pr.dur) {
      badges.push('<span class="badge">已看 ' + Math.round((pr.pos / pr.dur) * 100) + '%</span>');
    }

    var facts = [
      ['UP 主', it.owner || '未知'],
      ['合集', it.groupTitle || it.title],
      ['集/分P', it.subTitle ? (it.isEp ? it.subTitle : it.subTitle) : '—'],
      ['下载于', F.formatDate(it.addedAt) || '未知'],
      ['弹幕', it.hasDanmaku ? (it.danmakuCount ? it.danmakuCount + ' 条' : '本地文件') : '无'],
      ['视频编码', '<span id="codecFact">识别中…</span>'],
      [it.bvid ? 'BV 号' : 'AV 号', it.bvid || ('av' + (it.avid || '?'))],
      ['路径', it.path]
    ];
    if (!it.hasAudio && it.hasVideo) facts.push(['音频', '已合并 / 无独立音轨']);

    // 文件构成：一眼看出空间花在哪
    var mm = S.files[it.id];
    if (mm) {
      var parts = [];
      if (mm.video) parts.push('视频 ' + F.formatBytes(mm.video.size || 0));
      if (mm.audio) parts.push('音频 ' + F.formatBytes(mm.audio.size || 0));
      if (mm.danmaku) parts.push('弹幕 ' + F.formatBytes(mm.danmaku.size || 0));
      if (mm.cover) parts.push('封面 ' + F.formatBytes(mm.cover.size || 0));
      if (parts.length) facts.push(['文件构成', parts.join(' · ')]);
    }

    // 同组其他集：看番剧不用返回列表就能切集
    var siblings = S.items.filter(function (x) { return x.groupKey === it.groupKey && x.id !== it.id; });
    var siblingsHtml = '';
    if (siblings.length) {
      siblingsHtml = '<div class="dt-siblings"><div class="ds-hd">同组其他 ' + siblings.length + ' 集</div>' +
        '<div class="ds-list">' + siblings.map(function (x) {
          return '<button class="ds-item" data-play="' + esc(x.id) + '">' +
            '<span class="ds-sub">' + esc(x.subTitle || x.title) + '</span>' +
            '<span class="ds-dur">' + esc(F.formatDuration(x.duration)) + '</span>' +
            '</button>';
        }).join('') + '</div></div>';
    }

    var tagsHtml = (mk.tags || []).map(function (t) {
      return '<span class="tag">' + esc(t) + '</span>';
    }).join('');

    $('detailSheet').innerHTML =
      '<div class="sheet-grab"></div>' +
      '<div class="dt-cover" style="background:linear-gradient(135deg,hsl(' + hue + ' 62% var(--ph-l1)),hsl(' + hue + ' 52% var(--ph-l2)))">' +
        (url ? '<img src="' + esc(url) + '" alt="" referrerpolicy="no-referrer" onerror="this.remove()">' :
               '<span style="color:hsl(' + hue + ' 45% var(--ph-fg))">' + esc(firstChars(it.title)) + '</span>') +
        (it.hasVideo ? '<button class="play-fab" data-act="play" aria-label="播放"><svg><use href="#i-play"/></svg></button>' : '') +
      '</div>' +
      '<h2>' + esc(it.title) + '</h2>' +
      '<p class="sh-sub">' + esc(it.subTitle || (it.owner || '')) + '</p>' +
      '<div class="dt-badges">' + badges.join('') + '</div>' +
      '<div class="dt-acts">' +
        '<button class="btn primary" data-act="play">' +
          '<svg><use href="#i-play"/></svg><span>' + (pr && pr.pos > 5 ? '继续播放' : '播放') + '</span></button>' +
        '<button class="btn ghost icon-only" data-act="star" style="' + (mk.star ? 'color:#e8a33d;border-color:#e8a33d' : '') + '">' +
          '<svg><use href="#i-star"/></svg></button>' +
        '<button class="btn ghost icon-only" data-act="todo" style="' + (mk.todo ? 'color:var(--blue);border-color:var(--blue)' : '') + '">' +
          '<svg><use href="#i-clock"/></svg></button>' +
        '<button class="btn ghost icon-only" data-act="done" style="' + (mk.done ? 'color:var(--ok);border-color:var(--ok)' : '') + '">' +
          '<svg><use href="#i-eye"/></svg></button>' +
      '</div>' +
      '<div class="tag-input">' +
        '<input id="groupInput" list="groupOptions" placeholder="归入分组（留空 = 跟随自动分组）" value="' +
          esc(customGroupOf(it)) + '">' +
        '<button data-act="setgroup">归入</button>' +
      '</div>' +
      groupOptionsHTML() +
      '<div class="tag-input">' +
        '<input id="tagInput" placeholder="加标签，例如 睡前 / 待复习" enterkeyhint="done">' +
        '<button data-act="addtag">添加</button>' +
      '</div>' +
      (tagsHtml ? '<div class="dt-tags">' + tagsHtml + '</div>' : '') +
      '<dl class="dt-facts">' +
        facts.map(function (f) {
          var raw = f[0] === '视频编码';
          return '<div class="fact"><dt>' + f[0] + '</dt><dd' +
            (f[0] === '路径' || f[0] === 'BV 号' || f[0] === 'AV 号' ? ' class="mono"' : '') + '>' +
            (raw ? f[1] : esc(f[1])) + '</dd></div>';
        }).join('') +
      '</dl>' + siblingsHtml;

    $('detailWrap').hidden = false;

    var input = $('tagInput');
    if (input) {
      input.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') { e.preventDefault(); addTag(id, input.value); }
      });
    }

    fillCodecFact(it);
  }

  /** 读 video.m4s 文件头，识别编码并解释它是否容易卡 */
  function fillCodecFact(it) {
    var slot = $('codecFact');
    if (!slot) return;
    var m = S.files[it.id];
    var vp = m && m.video && m.video.path;
    if (!NATIVE || !vp || !window.BiliNative.readHead) {
      slot.textContent = m && m.video ? '浏览器无法预读文件头' : '无视频轨';
      if (!NATIVE) slot.textContent = '—';
      return;
    }
    try {
      var head = window.BiliNative.readHead(vp, 65536);
      var info = F.detectCodec(head);
      if (!info) { slot.textContent = '未识别'; return; }
      var hard = info.ease >= 3;
      slot.innerHTML = esc(info.codec) + (hard
        ? ' <span class="badge warn" style="margin-left:4px">软解吃力，可能卡顿</span>'
        : ' <span class="badge ok" style="margin-left:4px">解码友好</span>');
    } catch (e) {
      slot.textContent = '识别失败';
    }
  }

  function onDetailClick(e) {
    var pb = e.target.closest('[data-play]');
    if (pb) {
      // 同组快捷跳转：关掉详情直接播那一集（复用 playItem 的队列逻辑）
      $('detailWrap').hidden = true;
      var target = byId[pb.getAttribute('data-play')];
      if (target && player) playItem(target);
      return;
    }
    var rb = e.target.closest('[data-root]');
    if (rb) {
      $('detailWrap').hidden = true;
      nativeScan(rb.getAttribute('data-root'));
      return;
    }
    var btn = e.target.closest('[data-act]');
    if (!btn) return;
    var act = btn.dataset.act;

    if (act === 'close-sheet') { $('detailWrap').hidden = true; setTab('list'); return; }
    if (act === 'grant') {
      S.pendingRoot = S.reportRoot || S.rootName || '';
      S.permAsked = true;
      $('detailWrap').hidden = true;
      try { window.BiliNative.requestStorage(); } catch (e) { }
      toast('开「所有文件访问」后回来，会自动重扫这个目录');
      return;
    }
    if (act === 'copy-report') {
      var txt = window.__lastReport || '';
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(txt).then(function () { toast('已复制'); })
          .catch(function () { toast('复制失败，可长按文字手动选择'); });
      } else {
        toast('可长按文字手动复制');
      }
      return;
    }
    if (act === 'closestats') { closeSheet(); return; }
    if (act === 'aistats') { aiAnalyzeStats(); return; }
    if (act === 'aifetch') { fetchModels(); return; }
    if (act === 'aigo') { aiGroupAll(); return; }
    if (act === 'aiclear') {
      if (!confirm('清除所有「自定义分组」归组，恢复自动分组？')) return;
      $('detailWrap').hidden = true;
      clearCustomGroups();
      return;
    }
    if (act === 'scan-path') {
      var input = $('reportPath');
      var v = normRootPath(input ? input.value : '');
      $('detailWrap').hidden = true;
      if (!v || v === '/') { toast('先填一个路径'); return; }
      nativeScan(v);
      return;
    }

    var id = detailId;
    var it = byId[id];
    if (!it) return;

    if (act === 'play') {
      $('detailWrap').hidden = true;
      playItem(it);
      return;
    }
    if (act === 'star' || act === 'todo' || act === 'done') {
      toggleMark(id, act);
      openDetail(id);
      return;
    }
    if (act === 'setgroup') {
      var gi = $('groupInput');
      setCustomGroup(id, gi ? gi.value : '');
      return;
    }
    if (act === 'addtag') {
      addTag(id, $('tagInput').value);
      return;
    }
  }

  /** 现有分组名，给输入框当候选，避免同组两个写法 */
  function groupOptionsHTML() {
    var seen = {}, names = [];
    S.items.forEach(function (it) {
      var g = (S.marks[it.id] || {}).group;
      if (g && !seen[g]) { seen[g] = 1; names.push(g); }
    });
    names.sort(function (a, b) { return a.localeCompare(b, 'zh'); });
    if (!names.length) return '';
    return '<datalist id="groupOptions">' + names.map(function (n) {
      return '<option value="' + esc(n) + '"></option>';
    }).join('') + '</datalist>';
  }

  function setCustomGroup(id, raw) {
    var name = String(raw || '').trim().slice(0, 30);
    var mk = ensureMark(id);
    if (name) mk.group = name;
    else delete mk.group;
    delete mk.gseq;
    mk.updatedAt = Date.now();
    saveMark(mk);
    openDetail(id);
    render();
    toast(name ? ('已归入「' + name + '」') : '已恢复自动分组');
  }

  function addTag(id, raw) {
    var tags = String(raw || '').split(/[,，;；\s]+/).filter(Boolean);
    if (!tags.length) return;
    var mk = ensureMark(id);
    mk.tags = Array.from(new Set((mk.tags || []).concat(tags))).slice(0, 12);
    saveMark(mk);
    $('tagInput').value = '';
    openDetail(id);
    renderList();
    toast('已加标签');
  }

  /* ================= 诊断 ================= */

  var SCAN_REASON = {
    missing: '这个目录不存在',
    notdir: '这个路径不是文件夹',
    denied: '目录存在，但读不了（被系统拦住了）',
    noperm: '没拿到「所有文件访问」，目录里的文件被系统过滤成了空',
    empty: '目录能打开，但里面是空的',
    unknown: '未能读取'
  };

  function showScanReport(root, fileCount, reason) {
    if (!NATIVE) {
      toast('没有找到 entry.json，请确认选择的是 B 站缓存目录');
      return;
    }

    // 诊断要遍历最多四万文件，先给骨架再填，别让界面干等
    showReport('扫描诊断', '正在收集诊断信息…', '稍等，正在检查权限、候选目录和文件数量。');
    nativeJob(function () { return window.BiliNative.diagnose(); }, null, 60000, 'diagnose',
              window.BiliNative.diagnoseDirect
                ? function () { return window.BiliNative.diagnoseDirect(); } : null)
      .then(function (v) {
        renderScanReport(root, fileCount, reason, v || {});
      })
      .catch(function () {
        renderScanReport(root, fileCount, reason, {});
      });
  }

  function renderScanReport(root, fileCount, reason, info) {

    var target = root || info.picked || '';
    var L = [];
    if (reason) L.push('结果：' + (SCAN_REASON[reason] || reason));
    L.push('扫描目录：' + (target || '（未自动找到）'));
    if (typeof fileCount === 'number') L.push('读到文件：' + fileCount + ' 个');
    // 最近的原生任务记录：卡住时能看出是哪一步没回来
    if (jobLog.length) {
      L.push('');
      L.push('最近任务：');
      jobLog.slice(-8).forEach(function (j) {
        var d = new Date(j.t);
        var hh = ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2) +
                 ':' + ('0' + d.getSeconds()).slice(-2);
        L.push(' ' + hh + ' ' + j.label + '　' + (j.ms ? (j.ms / 1000).toFixed(1) + 's' : '—') + '　' + j.r);
      });
    }

    L.push('');
    L.push('设备：' + (info.device || '?') + '　Android ' + (info.sdk || '?'));

    var probes = info.probes || [];
    var canReadBase = false;
    probes.forEach(function (x) {
      if (x.path === '/storage/emulated/0' && x.listable) canReadBase = true;
    });
    L.push('所有文件访问：' + (info.allFiles ? '已开启'
      : (canReadBase ? '系统标志显示未开启（文件夹名能读到，但里面的文件会被过滤）' : '未开启')));

    if (probes.length) {
      L.push('');
      L.push('逐级检查（看是哪一层断的）：');
      probes.forEach(function (x) {
        var mark = x.listable ? '✓' : (x.exists ? '⚠' : '✕');
        var tail = x.listable ? (x.children + ' 项') : (x.exists ? '存在但读不了' : '不存在');
        L.push(' ' + mark + ' ' + x.path);
        L.push('      ' + tail);
      });
    }

    var cands = info.candidates || [];
    if (cands.length) {
      L.push('');
      L.push('候选目录：');
      cands.forEach(function (x) {
        var mark = x.listable ? '✓' : (x.exists ? '⚠' : '✕');
        var tail = x.listable ? (x.children + ' 项') : (x.exists ? '存在但读不了' : '不存在');
        L.push(' ' + mark + ' ' + x.path + '　' + tail);
      });
    }

    var bd = info.biliDirs || [];
    if (bd.length) {
      L.push('');
      L.push('Android/data 下与 bili 相关的包：');
      bd.forEach(function (d) {
        L.push(' · ' + d.pkg + (d.download ? ('：download 可读，' + d.count + ' 项')
                                           : '：download 读不了或不存在'));
      });
    }

    var blocked = reason === 'denied';
    cands.forEach(function (x) { if (!x.listable && x.exists) blocked = true; });

    var noAccess = reason === 'noperm'
      || (!info.allFiles && (reason === 'empty' || reason === 'denied'));

    var hint;
    if (reason === 'missing') {
      hint = '这个路径不存在。B 站可能把缓存放在了 SD 卡，或者你复制到了别的位置 —— 在下面改一下路径再扫。';
    } else if (noAccess) {
      hint = '路径没错，是系统没给读文件的权限：目录本身能打开（所以看到的是"空"），' +
             '但里面的 entry.json、.m4s 被过滤掉了。点下面的按钮开「所有文件访问」，回来会自动重扫这个目录。\n' +
             '如果已经开了还是这样，就把缓存复制到「内部存储 / Download」下再扫。';
    } else if (blocked) {
      hint = '目录存在但读不了 —— 系统/ROM 拦截了 Android/data（小米、华为上很常见，授了权也会拦）。\n' +
             '办法：系统「文件管理」→ 内部存储 → Android → data → 提示授权时点「前往查看」→ 进 tv.danmaku.bili → ' +
             '长按 download 复制 → 粘贴到「内部存储/Download」→ 回这里点扫描。';
    } else if (reason === 'empty') {
      hint = '目录能打开但里面确实没有文件。B 站可能把缓存换了位置，或者这个文件夹是之前建的、还没放东西。';
    } else {
      hint = '目录里没有 entry.json。可能选错了层级，试试上一级目录。';
    }

    showReport('扫描诊断', L.join('\n'), hint, { grant: noAccess, path: target });
  }

  /**
   * 解码能力探针。navigator.mediaCapabilities.decodingInfo 由浏览器内核回答：
   * supported = 能不能解；powerEfficient = 是不是走专用硬件解码电路。
   * 「能解但 powerEfficient=false」就是软解（CPU 硬算）——卡顿的来源。
   */
  function runDecodeProbe() {
    if (!navigator.mediaCapabilities || !navigator.mediaCapabilities.decodingInfo) {
      return showReport('本机解码能力', '', '这个内核不支持 mediaCapabilities 检测');
    }
    showReport('本机解码能力', '正在检测…', '每种编码各测一次 1080P30 的解码请求。');

    var tests = [
      ['H.264  8bit',  'video/mp4; codecs="avc1.640028"'],
      ['HEVC   8bit',  'video/mp4; codecs="hvc1.1.6.L93.B0"'],
      ['HEVC   10bit', 'video/mp4; codecs="hvc1.2.4.L153.B0"'],
      ['AV1    8bit',  'video/mp4; codecs="av01.0.08M.08"'],
      ['AV1    10bit', 'video/mp4; codecs="av01.0.10M.10"'],
      ['VP9    8bit',  'video/mp4; codecs="vp09.00.10.08"']
    ];
    // 原生侧：这台机器的硬件里到底有没有 AV1 解码器（MediaCodecList）
    var nativeLines = [];
    if (NATIVE && window.BiliNative.codecInfo) {
      try {
        var ci = JSON.parse(window.BiliNative.codecInfo()) || [];
        nativeLines.push('【系统硬件解码器（MediaCodec）】');
        ci.forEach(function (x) {
          if (x.error) { nativeLines.push('  读取失败：' + x.error); return; }
          var names = x.decoders || [];
          // 命名规律：c2.qcom.* / OMX.qcom.* = 高通芯片硬解；
          //           c2.android.* = Google 附带的软件解码器（CPU 算）
          var hw = names.filter(function (n) { return !/^c2\.android\.|^OMX\.google\./.test(n); });
          nativeLines.push(' ' + (hw.length ? '✓ 有硬解' : (names.length ? '△ 仅软解' : '✕ 无')) +
            '　' + x.label + '：' + (hw.length ? hw.join(' / ') : names.join(' / ') || '未注册'));
        });
        nativeLines.push('');
      } catch (e) { /* 忽略，网页侧结果照出 */ }
    }
    nativeLines.push('【WebView 内核实际会怎么解】');

    Promise.all(tests.map(function (t) {
      return navigator.mediaCapabilities.decodingInfo({
        type: 'file',
        video: {
          contentType: t[1], width: 1920, height: 1080,
          bitrate: 4000000, framerate: 30
        }
      }).then(function (r) { return [t[0], !!r.supported, !!r.powerEfficient]; })
        .catch(function () { return [t[0], false, false]; });
    })).then(function (rows) {
      var lines = rows.map(function (r) {
        var mark = !r[1] ? '✕ 不支持' : (r[2] ? '✓ 硬件解码' : '△ 只能软件解码');
        return ' ' + mark + '　' + r[0];
      });
      var av1Hard = rows.some(function (r) { return r[0].indexOf('AV1') === 0 && r[1] && r[2]; });
      var av1Soft = rows.some(function (r) { return r[0].indexOf('AV1') === 0 && r[1] && !r[2]; });
      var hint;
      if (av1Hard) {
        hint = '内核报告 AV1 有硬件解码。如果播放仍然卡，问题多半不在解码本身，' +
               '而在码率过高或我们的播放管理开销 —— 换 ExoPlayer 收益有限，先告诉我卡顿的具体表现。';
      } else if (av1Soft) {
        hint = '关键证据：这台机器有 AV1 硬解（旗舰芯片），但浏览器内核报告它没用上、在拿 CPU 软解。' +
               '这正是卡顿的来源，换 ExoPlayer 直连 MediaCodec 能解决。';
      } else {
        hint = '内核完全不支持 AV1。现在能播的可能是兜底路径。换 ExoPlayer 是唯一的正经出路。';
      }
      // 正在播放时附上实测丢帧率 —— 比任何推断都直接
      var qLines = [];
      if (player && player.isOpen && player.isOpen() && player._quality) {
        var q = player._quality();
        if (q && q.total > 0) {
          var pct = (q.dropped / q.total * 100).toFixed(1);
          qLines.push('');
          qLines.push('【当前播放实测】');
          qLines.push(' 总帧 ' + q.total + ' · 丢帧 ' + q.dropped + '（' + pct + '%）' +
                      (q.corrupted ? ' · 坏帧 ' + q.corrupted : ''));
          if (Number(pct) > 5) {
            hint = '实测丢帧 ' + pct + '%，明显偏高。内核虽走硬解，但渲染合成或我们的' +
                   '播放管理在丢帧 —— 告诉我卡顿出现的时间点（弹幕密集处？拖动后？），我按这个查。';
          } else if (Number(pct) > 1) {
            hint = '实测丢帧 ' + pct + '%，轻微。硬解通路正常，卡顿感更多来自偶发抖动。';
          }
        }
      }

      showReport('本机解码能力（1080P30 基准）',
        nativeLines.concat(lines).concat(qLines).join('\n'), hint);
    });
  }

  function showReport(title, text, hint, opts) {
    opts = opts || {};
    S.reportRoot = opts.path || '';
    $('detailSheet').innerHTML =
      '<div class="sheet-grab"></div>' +
      '<h2>' + esc(title) + '</h2>' +
      (hint ? '<p class="sh-sub">' + esc(hint).replace(/\n/g, '<br>') + '</p>' : '') +
      '<pre class="report">' + esc(text) + '</pre>' +
      '<div class="dt-acts">' +
        (opts.grant ? '<button class="btn primary" data-act="grant">去开「所有文件访问」</button>' : '') +
        '<button class="btn ghost" data-act="copy-report">复制</button>' +
        '<button class="btn ' + (opts.grant ? 'ghost' : 'primary') + '" data-act="close-sheet">知道了</button>' +
      '</div>' +
      '<div class="tag-input">' +
        '<input id="reportPath" placeholder="手动填路径，如 /sdcard/Download/bili" value="' +
          esc(opts.path || '') + '">' +
        '<button data-act="scan-path">扫描</button>' +
      '</div>';
    $('detailWrap').hidden = false;
    window.__lastReport = title + '\n' + (hint || '') + '\n\n' + text;
  }

  /* ================= 标记 ================= */

  /** 自定义分组名（用户/AI 覆盖），空串表示不覆盖 */
  function customGroupOf(it) {
    var mk = S.marks[it.id];
    return (mk && mk.group) ? mk.group : '';
  }

  function ensureMark(id) {
    if (!S.marks[id]) S.marks[id] = { id: id, star: false, todo: false, done: false, tags: [], note: '' };
    return S.marks[id];
  }

  function saveMark(mk) {
    mk.updatedAt = Date.now();
    return g.DB.put('marks', mk).then(function () { renderChips(); });
  }

  function toggleMark(id, field) {
    var mk = ensureMark(id);
    mk[field] = !mk[field];
    if (field === 'done' && mk.done) { mk.todo = false; }
    if (field === 'todo' && mk.todo) { mk.done = false; }
    saveMark(mk);
    renderList();
    renderChips();
  }

  function toast(msg, sticky) {
    var el = $('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toast._t);
    if (sticky) return;
    toast._t = setTimeout(function () { el.classList.remove('show'); }, 1900);
  }

  /* ================= 多选 ================= */

  function enterSelect(id) {
    S.selectMode = true;
    document.body.classList.add('selecting');
    $('selbar').hidden = false;
    $('btnSelect').classList.add('on');
    if (id) S.sel[id] = true;
    renderList();
    updateSelbar();
  }

  function exitSelect() {
    S.selectMode = false;
    S.sel = Object.create(null);
    document.body.classList.remove('selecting');
    $('selbar').hidden = true;
    $('btnSelect').classList.remove('on');
    renderList();
  }

  function toggleSel(id) {
    if (S.sel[id]) delete S.sel[id]; else S.sel[id] = true;
    var el = document.querySelector('.item[data-id="' + cssEscape(id) + '"]');
    if (el) el.classList.toggle('selected', !!S.sel[id]);
    updateSelbar();
  }

  function updateSelbar() {
    var n = Object.keys(S.sel).length;
    $('selCount').textContent = n;
  }

  function toggleSelectAll() {
    var items = filtered();
    var allSelected = items.length > 0 && items.every(function (it) { return S.sel[it.id]; });
    if (allSelected) S.sel = Object.create(null);
    else items.forEach(function (it) { S.sel[it.id] = true; });
    renderList();
    updateSelbar();
  }

  function selectedItems() {
    return S.items.filter(function (it) { return S.sel[it.id]; });
  }

  function batchAction(act) {
    var list = selectedItems();
    if (!list.length) { toast('先选几个视频'); return; }

    if (act === 'close') { exitSelect(); return; }
    if (act === 'export') { exportCSV(list, '选中视频'); return; }

    if (act === 'group') {
      var existing = [];
      S.items.forEach(function (it) {
        var g = (S.marks[it.id] || {}).group;
        if (g && existing.indexOf(g) < 0) existing.push(g);
      });
      var gname = prompt('把这 ' + list.length + ' 个视频归入分组（留空 = 跟随自动分组）' +
        (existing.length ? '\n已有：' + existing.join(' / ') : ''), '');
      if (gname === null) return;
      gname = gname.trim();
      var recs = list.map(function (it) {
        var mk = ensureMark(it.id);
        mk.group = gname;
        mk.updatedAt = Date.now();
        return mk;
      });
      g.DB.puts('marks', recs);
      renderList(); renderChips();
      toast(gname ? '已归入「' + gname + '」' : '已恢复自动分组');
      return;
    }

    if (act === 'tag') {
      var raw = prompt('给这 ' + list.length + ' 个视频加标签（逗号分隔）', '');
      if (!raw) return;
      var tags = raw.split(/[,，;；\s]+/).filter(Boolean);
      if (!tags.length) return;
      var recs = list.map(function (it) {
        var mk = ensureMark(it.id);
        mk.tags = Array.from(new Set((mk.tags || []).concat(tags))).slice(0, 12);
        mk.updatedAt = Date.now();
        return mk;
      });
      g.DB.puts('marks', recs);
      renderList(); renderChips();
      toast('已加标签');
      return;
    }

    var field = act === 'star' ? 'star' : act === 'todo' ? 'todo' : 'done';
    var target = !list.every(function (it) { return (S.marks[it.id] || EMPTY)[field]; });
    var out = list.map(function (it) {
      var mk = ensureMark(it.id);
      mk[field] = target;
      if (field === 'done' && target) mk.todo = false;
      if (field === 'todo' && target) mk.done = false;
      mk.updatedAt = Date.now();
      return mk;
    });
    g.DB.puts('marks', out);
    renderList(); renderChips();
    toast(target ? '已标记' : '已取消');
  }

  /* ================= 播放 ================= */

  function resolveMedia(item) {
    var mc = S.files[item.id];
    if (!mc || !mc.video) return null;
    return mc;
  }

  function playItem(it) {
    // 队列 = 当前列表的显示顺序（从这一条开始），所以会顺着分组一路播下去
    var order = (S.viewOrder && S.viewOrder.length)
      ? S.viewOrder
      : S.items.map(function (x) { return x.id; });
    var pos = order.indexOf(it.id);
    var seq = pos >= 0 ? order.slice(pos) : [it.id];
    var queue = [];
    seq.forEach(function (id) {
      var x = byId[id];
      if (x && x.hasVideo && S.files[x.id]) queue.push(x);
    });
    if (!queue.length) queue = [it];
    var ok = player.open(it, { queue: queue });
    if (!ok) {
      toast(S.demo ? '演示数据没有真实缓存文件' : '缓存文件已失效，请重新选择目录');
    }
  }

  /* ================= 扫描 ================= */

  /* ---------- 原生壳（APK）---------- */

  function setupNative() {
    var btn = $('btnPick');
    var label = btn ? btn.querySelector('span') : null;
    if (label) label.textContent = '扫描缓存目录';

    var tip = document.querySelector('.path-tip');
    if (tip) {
      tip.innerHTML =
        '<div class="pt-hd"><svg><use href="#i-info"/></svg><span>关于缓存目录</span></div>' +
        '<p>Android 11 起系统禁止应用直接读 <code>Android/data</code>，' +
        '「所有文件访问」也不管用。需要先把 <code>download</code> 复制到「内部存储 / Download」下。</p>' +
        '<p><b>文件夹叫什么名字都行</b>（<code>download</code>、<code>bili</code>、新建文件夹…），' +
        '程序会自己在 Download 里找含 entry.json 的目录；有多个时会让你选。</p>' +
        '<p class="muted">扫描时会在该目录放一个 <code>.nomedia</code>，避免缓存里的封面图被相册收录。' +
        '复制会占双份空间，建议只挑要看的视频复制。</p>';
    }
  }

  /** 用户手填的路径：去空格、去尾部斜杠、解 file:// */
  function normRootPath(p) {
    p = String(p || '').trim();
    if (/^file:\/\//i.test(p)) {
      try { p = decodeURIComponent(p.replace(/^file:\/\//i, '')); } catch (e) { p = p.slice(7); }
    }
    p = p.replace(/\/+$/, '');
    return p || '/';
  }

  /**
   * 跑一个原生重活：新版桥返回 token（后台执行），老版同步返回 JSON。
   * 统一成一个 Promise，调用方不用关心是哪一种。
   */
  var jobLog = [];   // 最近的原生任务记录，出问题时能在诊断里看到

  function logJob(label, ms, result) {
    jobLog.push({ t: Date.now(), label: label || 'job', ms: ms, r: result });
    if (jobLog.length > 24) jobLog.shift();
  }

  function nativeJob(call, onTick, timeoutMs, label, direct) {
    var startedAt = Date.now();
    return new Promise(function (resolve, reject) {
      var raw;
      try { raw = call(); }
      catch (e) {
        // 异步入口不存在/抛错（老桥、异常）→ 有同步兜底就用兜底，别直接失败
        if (typeof direct === 'function') {
          try {
            var dv = direct();
            logJob(label, 0, 'direct-call');
            resolve(parse(dv));
            return;
          } catch (e2) { /* 兜底也失败 */ }
        }
        logJob(label, 0, 'throw');
        reject(e);
        return;
      }

      function parse(txt) {
        try { return JSON.parse(txt); } catch (e) { return null; }
      }

      // 老桥：直接把结果 JSON 返回（对象 / 数组）
      var c0 = typeof raw === 'string' ? raw.charAt(0) : '';
      if (c0 === '{' || c0 === '[') { logJob(label, 0, 'sync'); resolve(parse(raw)); return; }

      if (!window.BiliNative.jobStatus && !window.BiliNative.walkStatus) {
        // 老桥没有异步通道，直接退回同步
        if (typeof direct === 'function') {
          try { logJob(label, 0, 'direct'); resolve(parse(direct())); } catch (e) { reject(e); }
          return;
        }
        reject(new Error('no-job-status'));
        return;
      }

      var tries = 0;
      var unknownStreak = 0;
      var finished = false;
      var limit = Math.ceil((timeoutMs || 180000) / 150);

      function done(st) {
        if (finished) return;
        finished = true;
        try { if (window.BiliNative.clearJob) window.BiliNative.clearJob(raw); } catch (e) { }
        logJob(label, Date.now() - startedAt,
               st.indexOf('ok:') === 0 ? 'ok' : String(st).slice(0, 40));
        if (st.indexOf('ok:') === 0) resolve(parse(st.slice(3)));
        else reject(new Error(String(st).replace(/^err:/, '')));
      }

      // 串行轮询：上一次没回来就不发下一次，避免并发把同一个结果读乱
      function poll() {
        if (finished) return;
        tries++;
        var st = 'unknown';
        var bridgeErr = '';
        try {
          // 必须带 this 调用桥方法（提取成变量再调用会丢 this）
          st = window.BiliNative.jobStatus
            ? window.BiliNative.jobStatus(raw)
            : window.BiliNative.walkStatus(raw);
        } catch (e) {
          bridgeErr = String((e && e.message) || e).slice(0, 40);
          st = 'unknown';
        }

        if (st === 'running') { unknownStreak = 0; if (onTick) onTick(tries); }
        else if (st === 'unknown') {
          unknownStreak++;
          // 连续查不到：先试同步通道，实在不行才判失败。
          // 某些机型的 WebView 里 jobStatus 就是不通，但同步调用一直是好的。
          if (unknownStreak >= 5 && typeof direct === 'function') {
            try {
              var d = direct();
              finished = true;
              try { if (window.BiliNative.clearJob) window.BiliNative.clearJob(raw); } catch (e2) { }
              logJob(label, Date.now() - startedAt, 'direct-fallback');
              resolve(parse(d));
              return;
            } catch (e3) { /* 兜底也失败，继续轮询到超时 */ }
          }
          if (unknownStreak > 12) {
            done('err:job-lost' + (bridgeErr ? ':' + bridgeErr : ''));
            return;
          }
          if (onTick) onTick(tries);
        } else { done(st); return; }

        if (tries > limit) { done('err:timeout'); return; }
        setTimeout(poll, 150);
      }
      setTimeout(poll, 120);
    });
  }

  /** 读一次目录；返回 {ok, files, reason} */
  function nativeWalk(root, onTick) {
    return nativeJob(function () { return window.BiliNative.walk(root); }, onTick, 180000,
                     'walk',
                     window.BiliNative.walkDirect
                       ? function () { return window.BiliNative.walkDirect(root); } : null)
      .then(function (res) {
        if (Object.prototype.toString.call(res) === '[object Array]') {
          return { ok: true, files: res };
        }
        return res || { ok: false, reason: 'error' };
      })
      .catch(function () { return { ok: false, reason: 'error' }; });
  }

  /** 列出候选目录（后台扫描根目录，可能上百毫秒） */
  function listRootsAsync() {
    if (!NATIVE) return Promise.resolve([]);
    return nativeJob(function () { return window.BiliNative.listRoots(); }, null, 30000, 'roots',
                     window.BiliNative.listRootsDirect
                       ? function () { return window.BiliNative.listRootsDirect(); } : null)
      .then(function (v) {
        return Object.prototype.toString.call(v) === '[object Array]' ? v : [];
      })
      .catch(function () { return []; });
  }

  /** 一次启动只弹一次授权，避免反复跳设置页 */
  function askStorageOnce() {
    if (S.permAsked) return false;
    S.permAsked = true;
    try { window.BiliNative.requestStorage(); } catch (e) { }
    toast('读取被系统拦住了，授权后会自动重扫');
    return true;
  }

  function quietFail(reason) {
    if (!S.items.length) { render(); return; }
    if (reason === 'denied') toast('读不到缓存目录，显示的是上次的列表');
    else if (reason === 'missing') toast('上次的缓存目录不在了，显示的是上次的列表');
  }

  function nativeScan(root, quiet) {
    if (!window.BiliNative) return;
    if (S.scanning) {
      // 看门狗：扫描已卡超过 45 秒（任务表丢失、bridge 异常等），强制复位再重来，
      // 否则用户会永远卡在"正在扫描"里，点任何按钮都没反应。
      var stuck = Date.now() - (S.scanStartedAt || 0);
      if (stuck > 45000) {
        S.scanning = false;
        S.rescanQueued = null;
      } else {
        // 正常扫描中：排队补跑，不再静默丢弃
        if (!quiet) {
          S.rescanQueued = root || true;
          toast('正在扫描中…完成后会自动按你的要求再扫一次');
        }
        return;
      }
    }
    S.scanStartedAt = Date.now();
    if (root) root = normRootPath(root);

    // 候选顺序：手动指定 > 上次成功扫描的 > 自动发现的
    var order = [];
    function addPath(p) { if (p && order.indexOf(p) < 0) order.push(p); }

    if (root) { addPath(root); begin(); return; }

    // 自动模式：上次成功扫描的目录优先，其次自动发现（都在后台跑）
    var last = (S.rootName && S.rootName.charAt(0) === '/') ? S.rootName : '';
    addPath(last);
    S.scanning = true;
    S.scanStartedAt = S.scanStartedAt || Date.now();
    if (!quiet) showScanning('正在读取目录…', 0);

    listRootsAsync().then(function (found) {
      found.forEach(function (r) { addPath(r.path); });

      if (!quiet && !last && found.length > 1) {
        S.scanning = false;
        showRootChooser(found);
        return;
      }
      begin();
    });

    function begin() {
      if (!order.length) {
        S.scanning = false;
        // 一个候选目录都没有：先把界面还原（否则会一直停在「正在读取目录…」），
        // 再弹系统的目录选择。
        render();
        if (quiet) { quietFail('missing'); return; }
        window.BiliNative.promptRoot();
        return;
      }
      S.scanning = true;
      if (!quiet) showScanning('正在读取目录…', 0);
      tryPath(0, '');
    }

    function tryPath(i, lastReason) {
      if (i >= order.length) {
        S.scanning = false;
        render();
        if (quiet) { quietFail(lastReason); return; }
        showScanReport(order[order.length - 1], 0, lastReason || 'unknown');
        return;
      }
      var path = order[i];
      setTimeout(function () {
        nativeWalk(path, quiet ? null : function (n) {
          if (n % 8 === 0) showScanning('正在读取目录…', 0);
        }).then(function (res) {
          var arr = (res && res.files) || [];

          // 只有「系统说没权限」时才跳设置页；权限已给却被拦（Android/data）
          // 跳过去也没用，直接给诊断和复制方案
          if (res && res.reason === 'denied'
              && !window.BiliNative.hasStorage() && askStorageOnce()) {
            S.scanning = false;
            render();
            return;
          }

          if (!arr.length) {
            var why = (res && res.reason) || 'empty';
            // 没拿到「所有文件访问」时，系统会把非媒体文件（entry.json/.m4s）过滤掉，
            // 目录看起来是空的。这种情况必须报权限，不能报"空目录"。
            if (!window.BiliNative.hasStorage() &&
                (why === 'empty' || why === 'denied' || why === 'unknown')) {
              S.pendingRoot = path;
              S.scanning = false;
              render();
              if (quiet) { quietFail('denied'); return; }
              if (!S.items.length && !S.permAsked) {   // 首次使用：直接跳授权，少点两下
                S.permAsked = true;
                try { window.BiliNative.requestStorage(); } catch (e) { }
                toast('开「所有文件访问」后会自动重扫这个目录');
                return;
              }
              showScanReport(path, 0, 'noperm');
              return;
            }
            tryPath(i + 1, why);
            return;
          }

          var raw = arr.map(function (a) {
            return { path: a[0], name: a[1], size: a[2], file: null };
          });
          S.lastTruncated = !!(res && res.truncated);
          try { window.BiliNative.hideFromGallery(path); } catch (e) { }
          ingest(raw, path, false, quiet);
        }).catch(function (err) {
          // 关键：任务失败必须复位，否则 S.scanning 永远 true，
          // 用户看到"正在读取目录…"卡死，之后每次重扫都被当成"扫描中"跳过。
          S.scanning = false;
          S.scanStartedAt = 0;
          var msg = String((err && err.message) || err || '未知');
          render();
          if (quiet) { quietFail('error'); return; }
          if (msg === 'job-lost') {
            toast('扫描任务丢了（应用可能被系统回收过），请再点一次扫描');
          } else if (msg === 'timeout') {
            toast('扫描超时：目录可能太大。建议把路径指向更小的文件夹');
          } else {
            toast('扫描失败：' + msg.slice(0, 40));
          }
        });
      }, i === 0 ? 40 : 10);
    }
  }

  /** 检测到多个缓存目录时让用户点选 */
  function showRootChooser(roots) {
    var html = '<div class="sheet-grab"></div><h2>选择缓存目录</h2>' +
      '<p class="sh-sub">找到 ' + roots.length + ' 个像 B 站缓存的文件夹，点一个开始扫描</p>' +
      '<div class="row-list">';
    roots.forEach(function (r) {
      var name = r.path.split('/').pop() || r.path;
      html += '<button class="row" data-root="' + esc(r.path) + '">' +
        '<svg><use href="#i-folder"/></svg>' +
        '<span class="row-t">' + esc(name) +
        '<small>' + esc(r.path) + ' · ' + r.entries + ' 个视频</small></span>' +
        '<svg class="chev"><use href="#i-chevron"/></svg>' +
      '</button>';
    });
    html += '</div>';
    $('detailSheet').innerHTML = html;
    $('detailWrap').hidden = false;
  }

  function nativeMedia(files) {
    var e = F.mediaEntries(files);
    function u(x) {
      return x ? { url: window.BiliNative.mediaUrl(x.path), path: x.path, size: x.size || 0 } : null;
    }
    return {
      video: u(e.video), audio: u(e.audio),
      danmaku: u(e.danmaku), cover: u(e.cover), merged: e.merged
    };
  }

  function pickFolder() {
    if (NATIVE) { nativeScan(); return; }   // 扫描中会排队补跑，不再静默丢弃
    if (S.scanning) return;
    if (typeof g.showDirectoryPicker === 'function') {
      g.showDirectoryPicker({ id: 'bili-cache', mode: 'read', startIn: 'downloads' })
        .then(function (handle) {
          g.DB.put('kv', { id: 'dir', v: handle, at: Date.now() }).then(function (ok) {
            if (!ok) return;
            S.hasHandle = true;
            $('btnResume').hidden = false;
          }).catch(function () {});
          return scanHandle(handle);
        })
        .catch(function (err) {
          if (err && err.name === 'AbortError') return;
          $('dirInput').click();
        });
    } else {
      $('dirInput').click();
    }
  }

  function resumeHandle() {
    g.DB.get('kv', 'dir').then(function (rec) {
      if (!rec || !rec.v) { toast('没有可恢复的目录，请重新选择'); return; }
      var handle = rec.v;
      var opts = { mode: 'read' };
      return Promise.resolve(handle.queryPermission ? handle.queryPermission(opts) : 'granted')
        .then(function (perm) {
          if (perm === 'granted') return 'granted';
          return handle.requestPermission ? handle.requestPermission(opts) : 'denied';
        })
        .then(function (perm) {
          if (perm !== 'granted') throw new Error('denied');
          return scanHandle(handle);
        });
    }).catch(function (e) {
      toast('授权失败，请重新选择目录');
      $('dirInput').click();
    });
  }

  function scanHandle(handle) {
    S.scanning = true;
    showScanning('正在读取目录…', 0);
    var out = [];
    return walkHandle(handle, handle.name, out, function (n) {
      if (n % 12 === 0) showScanning('正在读取目录…', n);
    }).then(function () {
      S.scanning = false;
      if (!out.length) { toast('这个目录里没有找到缓存文件'); render(); return; }
      return ingest(out, handle.name, false);
    }).catch(function (e) {
      S.scanning = false;
      toast('读取目录失败：' + (e && e.message ? e.message : '未知错误'));
      render();
    });
  }

  function walkHandle(dir, prefix, out, tick) {
    var entries = dir.entries();
    var count = 0;

    function step() {
      return entries.next().then(function (r) {
        if (r.done) return;
        var name = r.value[0], h = r.value[1];
        var p = prefix ? prefix + '/' + name : name;
        if (h.kind === 'file') {
          count++; tick(count);
          if (F.classify(name) !== 'other') {
            return h.getFile().then(function (f) {
              out.push({ path: p, name: name, size: f.size, file: f });
            }).catch(function () {}).then(step);
          }
          return step();
        }
        if (h.kind === 'directory') {
          return walkHandle(h, p, out, tick).then(step);
        }
        return step();
      });
    }
    return step();
  }

  function readEntryDir(entry) {
    var out = [];
    showScanning('正在读取拖入的目录…', 0);
    function walk(dirEntry, prefix) {
      return new Promise(function (resolve) {
        var reader = dirEntry.createReader();
        var all = [];
        function readMore() {
          reader.readEntries(function (ents) {
            if (!ents.length) {
              Promise.all(all).then(function () { resolve(); });
              return;
            }
            ents.forEach(function (e) {
              var p = prefix ? prefix + '/' + e.name : e.name;
              if (e.isFile) {
                all.push(new Promise(function (res) {
                  e.file(function (f) {
                    if (F.classify(e.name) !== 'other') {
                      out.push({ path: p, name: e.name, size: f.size, file: f });
                    }
                    res();
                  }, function () { res(); });
                }));
              } else if (e.isDirectory) {
                all.push(walk(e, p));
              }
            });
            readMore();
          }, function () { resolve(); });
        }
        readMore();
      });
    }
    walk(entry, entry.name).then(function () {
      if (!out.length) { toast('目录里没有缓存文件'); render(); return; }
      ingest(out, entry.name, false);
    });
  }

  function showScanning(text, n) {
    $('empty').hidden = true;
    $('overview').hidden = true;
    $('toolbar').hidden = true;
    $('listEnd').hidden = true;
    $('list').innerHTML = '<div class="scanning">' +
      '<div class="spinner"></div><p>' + esc(text) + (n ? '（' + n + ' 个文件）' : '') + '</p></div>';
  }

  function ingest(raw, rootName, demo, quiet) {
    S.scanning = true;
    if (!quiet) showScanning('正在解析缓存…', raw.length);
    var packed = F.groupFilesByEntry(raw);
    var buckets = packed.buckets;
    var items = [];
    var filesMap = Object.create(null);

    if (!buckets.length) {
      S.scanning = false;
      render();
      // 启动时的静默刷新不该弹诊断面板，保留上次的列表就行
      if (!quiet) showScanReport(rootName, raw.length);
      return Promise.resolve();
    }

    var i = 0;
    var CH = 6;

    function nextBatch() {
      if (i >= buckets.length) return Promise.resolve();
      var slice = buckets.slice(i, i + CH);
      i += CH;
      return Promise.all(slice.map(function (b) {
        return readBucket(b, items, filesMap);
      })).then(function () {
        if (!quiet) {
          showScanning('正在解析缓存… ' + Math.min(i, buckets.length) +
                       ' / ' + buckets.length, raw.length);
        }
        return new Promise(function (r) { setTimeout(r, 0); }).then(nextBatch);
      });
    }

    return nextBatch().then(function () {
      S.scanning = false;
      S.scanStartedAt = 0;
      finishIngest(items, filesMap, rootName, demo, quiet);
    }).catch(function (e) {
      S.scanning = false;
      toast('解析出错：' + (e && e.message ? e.message : '未知错误'));
      render();
    });
  }

  /** 目录指纹：文件名+大小，没变就不用重读 entry.json 重新解析 */
  function dirSig(files) {
    var parts = [];
    for (var i = 0; i < files.length; i++) parts.push(files[i].name + ':' + files[i].size);
    parts.sort();
    return F.hash32(parts.join('|')) + ':' + files.length;
  }

  /** 本地服务端口每次都可能变，缓存里只存路径，用时重建 URL */
  function rehydrateMedia(m) {
    if (!m) return m;
    function u(x) {
      return (x && x.path)
        ? { url: window.BiliNative.mediaUrl(x.path), path: x.path, size: x.size || 0 }
        : x;
    }
    return { video: u(m.video), audio: u(m.audio), danmaku: u(m.danmaku),
             cover: u(m.cover), merged: m.merged };
  }

  /** 存缓存前剥掉 url，只留 path/size */
  function slimMedia(m) {
    if (!m) return m;
    function s(x) { return (x && x.path) ? { path: x.path, size: x.size || 0 } : x; }
    return { video: s(m.video), audio: s(m.audio), danmaku: s(m.danmaku),
             cover: s(m.cover), merged: m.merged };
  }

  function readBucket(b, items, filesMap) {
    var sig = dirSig(b.files || []);
    var cached = S.scanCache[b.dir];
    if (cached && cached.sig === sig && cached.item) {
      items.push(cached.item);
      filesMap[cached.item.id] = rehydrateMedia(cached.media);
      return Promise.resolve();
    }

    var ef = b.entryFile.file;
    var txt;
    if (ef && ef.text) txt = ef.text();
    else if (NATIVE) txt = Promise.resolve(window.BiliNative.readText(b.entryFile.path));
    else txt = Promise.resolve('');
    return Promise.resolve(txt).then(function (t) {
      var item = F.parseEntry(t, b.dir, b.files);
      if (!item) return;
      var media = NATIVE ? nativeMedia(b.files) : F.mediaOf(b.files);
      S.scanCache[b.dir] = { sig: sig, item: item,
                             media: NATIVE ? slimMedia(media) : media };
      items.push(item);
      filesMap[item.id] = media;
    }).catch(function () {});
  }

  function finishIngest(items, filesMap, rootName, demo, quiet) {
    // 新增 = 本次有、上次没有的条目
    var newCount = 0;
    if (!demo) {
      var oldIds = S.items.reduce(function (o, it) { o[it.id] = 1; return o; }, Object.create(null));
      items.forEach(function (it) { if (!oldIds[it.id]) newCount++; });
      S.lastNewCount = newCount;
    }
    // 清理旧封面 URL
    Object.keys(S.coverUrls).forEach(function (k) {
      try { URL.revokeObjectURL(S.coverUrls[k]); } catch (e) { /* ignore */ }
    });
    S.coverUrls = Object.create(null);
    S.files = filesMap || Object.create(null);
    S.items = items;
    S.demo = !!demo;
    S.rootName = rootName || '缓存目录';
    S.scannedAt = Date.now();
    S.selectMode = false;
    S.sel = Object.create(null);
    document.body.classList.remove('selecting');
    $('selbar').hidden = true;
    $('btnSelect').classList.remove('on');

    byId = Object.create(null);
    items.forEach(function (it) {
      byId[it.id] = it;
      // 留一份轻量信息：以后缓存被删，统计仍能显示标题
      S.meta[it.id] = {
        t: it.title || '', s: it.subTitle || '',
        g: it.groupTitle || '', k: it.groupKey || '', o: it.owner || ''
      };
    });
    saveMeta();

    F.buildGroups(items); // 生成 groupTitle

    saveSnapshot();
    // 扫描缓存落盘（跨启动也能跳过没变化的目录）
    try { g.DB.put('kv', { id: 'scancache', v: S.scanCache }); } catch (e) { }
    render();
    if (S.tab === 'dir') renderDirPage();

    if (!quiet) {
      var st = F.statsOf(items);
      toast('识别到 ' + st.count + ' 个视频 · ' + F.formatBytes(st.bytes) +
            (st.incomplete ? '（' + st.incomplete + ' 个未完成）' : ''));
    }

    if (S.lastTruncated) {
      setTimeout(function () {
        toast('注意：目录文件超过 6 万个，只扫到了前面一部分。' +
              '把扫描路径指向更小的文件夹（如 download 子目录）会更准更快。', true);
      }, quiet ? 300 : 2200);
    }

    // 扫描期间用户又发起了手动扫描（比如刚覆盖完文件）→ 现在补跑
    if (S.rescanQueued) {
      var rq = S.rescanQueued;
      S.rescanQueued = null;
      setTimeout(function () {
        nativeScan(rq === true ? null : rq, false);
      }, 250);
    }
  }

  var MEDIA_KEYS = ['video', 'audio', 'danmaku', 'cover'];

  /** 把 S.files 压成「只有路径」的形式存进快照 —— 重启后不用重扫就能播 */
  function serializeMedia() {
    var out = {};
    Object.keys(S.files).forEach(function (id) {
      var m = S.files[id];
      if (!m) return;
      var rec = {}, any = false;
      MEDIA_KEYS.forEach(function (k) {
        var o = m[k];
        if (o && o.path) { rec[k] = o.path; any = true; }
      });
      if (!any) return;               // 浏览器模式的 File 无法持久化
      rec.merged = !!m.merged;
      out[id] = rec;
    });
    return out;
  }

  /** 用当前端口重建播放地址，避免快照里存着上一轮的端口 */
  function restoreMedia(saved) {
    var out = Object.create(null);
    if (!saved || !window.BiliNative) return out;
    Object.keys(saved).forEach(function (id) {
      var rec = saved[id];
      if (!rec) return;
      var m = { merged: !!rec.merged };
      MEDIA_KEYS.forEach(function (k) {
        m[k] = rec[k]
          ? { url: window.BiliNative.mediaUrl(rec[k]), path: rec[k] }
          : null;
      });
      if (m.video) out[id] = m;
    });
    return out;
  }

  function saveSnapshot() {
    var payload = {
      items: S.items,
      rootName: S.rootName,
      scannedAt: S.scannedAt,
      demo: S.demo,
      media: serializeMedia()
    };
    try {
      g.DB.put('kv', { id: 'items', v: payload });
    } catch (e) { /* 超限就不存 */ }
  }

  /* ================= 演示数据 ================= */

  function loadDemo() {
    var now = Date.now();
    var H = 3600000;
    var MB = 1048576;
    var specs = [
      { t: '某个夏日', season: 9001, ep: true, up: '夏日工作室', q: 80, items: [
        ['第1话 起风了', 24.5, 380], ['第2话 落雨了', 24.2, 372], ['第3话 天晴了', 23.9, 366]
      ] },
      { t: '硬核科普合集', av: 909, up: '科普菌', q: 64, items: [
        ['P1 宇宙的尺度', 18.3, 210], ['P2 时间的形状', 22.1, 260], ['P3 熵与信息', 26.4, 300], ['P4 尾声', 12.0, 150]
      ] },
      { t: '手冲咖啡入门', av: 808, up: '豆子研究所', q: 120, items: [
        ['P1 器具准备', 9.4, 260], ['P2 研磨与水温', 14.2, 340]
      ] },
      { t: '深夜电台 · 第 12 期', av: 707, up: '低频电台', q: 32, items: [
        ['第12期 一个人的城市', 62.5, 180]
      ] },
      { t: '一场没下完的直播回放', av: 606, up: '断网侠', q: 80, items: [
        ['上半场', 45.0, 420, false]
      ] }
    ];

    var items = [];
    specs.forEach(function (sp, gi) {
      sp.items.forEach(function (arr, ii) {
        var dur = arr[1] * 60000;
        var bytes = arr[2] * MB;
        var complete = arr[3] !== false;
        items.push({
          id: 'demo:' + (sp.season || sp.av) + ':' + ii,
          title: sp.t,
          subTitle: sp.ep ? arr[0] : (sp.items.length > 1 ? arr[0] : ''),
          isEp: !!sp.ep,
          page: ii + 1,
          orderIndex: ii + 1,
          owner: sp.up,
          ownerId: 1000 + gi,
          cover: '',
          quality: sp.q,
          qualityLabel: F.qualityLabel(sp.q),
          duration: dur,
          bytes: bytes,
          declaredBytes: bytes,
          complete: complete,
          addedAt: now - (gi * 13 + ii) * 26 * H,
          bvid: 'BV1demo' + (1000 + gi) + ii,
          avid: sp.season || sp.av,
          cid: 5000 + gi * 10 + ii,
          seasonId: sp.season || 0,
          danmakuCount: complete ? 800 + ii * 137 : 0,
          mediaType: 2,
          isCharge: false,
          groupKey: sp.season ? 'season:' + sp.season : 'av:' + sp.av,
          groupTitle: '',
          groupKind: sp.season ? 'season' : 'video',
          path: 'demo/' + (sp.season || sp.av) + '/c_' + (5000 + gi * 10 + ii),
          absPath: '',
          hasVideo: true,
          hasAudio: true,
          hasDanmaku: complete,
          hasLocalCover: false,
          merged: false
        });
      });
    });

    // 预置一些观看进度，让「看了一半」有内容
    S.progress[items[0].id] = { pos: 620, dur: 1470, finished: false, at: now };
    S.progress[items[3].id] = { pos: 700, dur: 1326, finished: false, at: now };
    S.marks[items[6].id] = { id: items[6].id, star: true, todo: true, done: false, tags: ['通勤'], note: '' };
    S.marks[items[2].id] = { id: items[2].id, star: false, todo: false, done: true, tags: [], note: '' };

    finishIngest(items, Object.create(null), '示例数据 / download', true);
    window.scrollTo({ top: 0 });
  }

  /* ================= 导出 ================= */

  function exportCSV(items, label) {
    var head = ['标题', '分P/集数', 'UP主', 'BV号', 'CID', '清晰度', '时长', '时长(秒)',
                '体积', '体积(字节)', '下载时间', '缓存状态', '收藏', '待看', '已看',
                '标签', '自定义分组', '观看次数', '观看时长(分钟)', '观看进度(%)', '相对路径'];
    var rows = items.map(function (it) {
      var mk = S.marks[it.id] || EMPTY;
      var pr = S.progress[it.id];
      var w = S.watch[it.id] || {};
      return [
        it.title, it.subTitle, it.owner, it.bvid, it.cid, it.qualityLabel,
        F.formatDuration(it.duration), Math.round((it.duration || 0) / 1000),
        F.formatBytes(it.bytes), it.bytes || 0, F.formatDate(it.addedAt),
        it.complete ? '完整' : '未完成',
        mk.star ? '是' : '', mk.todo ? '是' : '', mk.done ? '是' : '',
        (mk.tags || []).join(' '),
        mk.group || '',
        w.n || 0,
        Math.round((w.ms || 0) / 60000),
        pr && pr.dur ? Math.round((pr.pos / pr.dur) * 100) : 0,
        it.path
      ].map(function (v) { return '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"'; }).join(',');
    });
    var csv = '\uFEFF' + head.map(function (h) { return '"' + h + '"'; }).join(',') + '\r\n' + rows.join('\r\n');
    download(csv, 'bili-cache-' + label + '-' + dateStr() + '.csv', 'text/csv;charset=utf-8');
    toast('已导出 ' + items.length + ' 条 CSV');
  }

  function exportJSON(items) {
    var data = items.map(function (it) {
      var mk = S.marks[it.id] || EMPTY;
      var pr = S.progress[it.id];
      var w = S.watch[it.id];
      return Object.assign({}, it, {
        star: !!mk.star, todo: !!mk.todo, done: !!mk.done, tags: mk.tags || [],
        customGroup: mk.group || '',
        progress: pr ? { pos: pr.pos, dur: pr.dur, finished: !!pr.finished } : null,
        watch: w ? { plays: w.n || 0, ms: w.ms || 0, lastAt: w.at || 0 } : null
      });
    });
    download(JSON.stringify({ exportedAt: new Date().toISOString(), count: data.length, items: data }, null, 2),
      'bili-cache-' + dateStr() + '.json', 'application/json');
    toast('已导出 JSON');
  }

  /**
   * 从 JSON 备份恢复标记 / 分组 / 进度 / 观看统计。
   * 原生用系统文件选择器（WebView 里 <input type=file> 不可用）；网页版用 input。
   */
  function importJSON() {
    if (NATIVE) {
      if (!window.BiliNative.pickJson) return toast('当前版本不支持导入');
      if (!window.BiliNative.pickJson()) return toast('无法打开文件选择器');
      toast('请选择 JSON 备份文件…', true);
      var tries = 0;
      var timer = setInterval(function () {
        tries++;
        if (tries > 600) { clearInterval(timer); toast('等待选择超时'); return; }
        var raw = '';
        try { raw = window.BiliNative.takePendingJson(); } catch (e) { return; }
        if (!raw) return;
        var r;
        try { r = JSON.parse(raw); } catch (e) { return; }
        if (r.state === 'waiting') return;
        clearInterval(timer);
        if (r.state === 'cancel') { toast('已取消导入'); return; }
        applyImport(r.data);
      }, 300);
      return;
    }

    var inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = '.json,application/json';
    inp.onchange = function () {
      var f = inp.files && inp.files[0];
      if (!f) return;
      var rd = new FileReader();
      rd.onload = function () { applyImport(String(rd.result || '')); };
      rd.readAsText(f);
    };
    inp.click();
  }

  function applyImport(text) {
    var obj;
    try { obj = JSON.parse(text); } catch (e) { return toast('文件不是有效的 JSON'); }
    var list = obj && obj.items;
    if (!Array.isArray(list) || !list.length) return toast('备份里没有可恢复的条目');

    var markRecs = [], progRecs = [], wCount = 0;
    list.forEach(function (x) {
      if (!x || !x.id) return;
      var hasMark = x.star || x.todo || x.done ||
        (Array.isArray(x.tags) && x.tags.length) || x.customGroup;
      if (hasMark) {
        var old = S.marks[x.id] || EMPTY;
        var rec = {
          id: x.id,
          star: !!(x.star || old.star),
          todo: !!(x.todo || old.todo),
          done: !!(x.done || old.done),
          tags: Array.from(new Set((old.tags || []).concat(Array.isArray(x.tags) ? x.tags : []))).slice(0, 20),
          group: x.customGroup || old.group || '',
          updatedAt: Date.now()
        };
        S.marks[x.id] = rec;
        markRecs.push(rec);
      }
      if (x.progress && typeof x.progress.pos === 'number' && x.progress.pos > 0) {
        var p = { id: x.id, pos: x.progress.pos, dur: x.progress.dur || 0,
                  finished: !!x.progress.finished, at: Date.now() };
        S.progress[x.id] = p;
        progRecs.push(p);
      }
      if (x.watch) {
        var w = S.watch[x.id] || { n: 0, ms: 0 };
        w.n = Math.max(w.n || 0, x.watch.plays || 0);
        w.ms = Math.max(w.ms || 0, x.watch.ms || 0);
        w.at = Math.max(w.at || 0, x.watch.lastAt || 0);
        S.watch[x.id] = w;
        wCount++;
      }
    });

    if (wCount) {
      try { localStorage.setItem('bcm.watch', JSON.stringify(S.watch)); } catch (e) { }
    }
    var jobs = [];
    if (markRecs.length) jobs.push(g.DB.puts('marks', markRecs));
    if (progRecs.length) jobs.push(g.DB.puts('progress', progRecs));
    Promise.all(jobs).then(function () {
      render(); renderChips(); renderOverview();
      if (S.tab === 'stats') renderStatsPage();
      toast('已恢复 ' + markRecs.length + ' 条标记 / ' + progRecs.length + ' 条进度');
    }).catch(function () {
      render(); renderChips();
      toast('已恢复到内存，但写入数据库失败');
    });
  }

  function download(text, name, mime) {
    if (NATIVE) {
      var saved = window.BiliNative.saveText(name, text);
      toast(saved ? '已导出到 ' + saved : '导出失败');
      return;
    }
    var blob = new Blob([text], { type: mime });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    setTimeout(function () {
      URL.revokeObjectURL(url);
      a.remove();
    }, 1200);
  }

  function dateStr() {
    var d = new Date();
    var p = function (v) { return v < 10 ? '0' + v : v; };
    return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate());
  }

  /* ================= AI 分组 ================= */

  function loadAiCfg() {
    try { return JSON.parse(localStorage.getItem('bcm.ai') || '{}') || {}; } catch (e) { return {}; }
  }
  function saveAiCfg(cfg) {
    try { localStorage.setItem('bcm.ai', JSON.stringify(cfg)); } catch (e) { }
  }

  function extractJson(text) {
    var t = String(text || '').trim();
    var i = t.indexOf('{'), j = t.lastIndexOf('}');
    if (i < 0 || j <= i) return null;
    try { return JSON.parse(t.slice(i, j + 1)); } catch (e) { return null; }
  }

  function normBase(u) {
    u = String(u || '').trim().replace(/\/+$/, '');
    return u.replace(/\/chat\/completions$/, '');
  }

  /** 原生走代理（绕 CORS），网页版直接 fetch */
  /**
   * 文件通道：结果由原生写到文件，这里轮询 readText 取回。
   * 不经过任务表，专门绕开某些机型 httpStatus 永远 unknown 的问题。
   */
  function httpRequestViaFile(method, url, headers, body) {
    return new Promise(function (resolve, reject) {
      var path;
      try {
        path = window.BiliNative.httpRequestFile(method, url,
          JSON.stringify(headers || {}), body || '');
      } catch (e) { reject(new Error(String((e && e.message) || e))); return; }
      if (!path) { reject(new Error('无法创建请求任务')); return; }

      var tries = 0;
      var timer = setInterval(function () {
        tries++;
        if (S.aiAbort) { clearInterval(timer); reject(new Error('已取消')); return; }
        var txt = '';
        try { txt = window.BiliNative.readText(path); } catch (e) { }
        if (txt && txt.charAt(0) === '{') {
          clearInterval(timer);
          try { if (window.BiliNative.deleteHttpTemp) window.BiliNative.deleteHttpTemp(path); } catch (e) { }
          var r;
          try { r = JSON.parse(txt); } catch (e) { reject(new Error('返回无法解析')); return; }
          if (r.error) reject(new Error(String(r.error)));
          else resolve(r);
          return;
        }
        if (tries > 2400) { clearInterval(timer); reject(new Error('接口 10 分钟未响应')); }
      }, 250);
    });
  }

  function httpRequestAsync(method, url, headers, body) {
    // 优先走文件通道（不依赖任务表）；没有这个桥再退回 token 轮询
    if (NATIVE && window.BiliNative.httpRequestFile) {
      return httpRequestViaFile(method, url, headers, body);
    }
    if (NATIVE && window.BiliNative.httpRequest) {
      return new Promise(function (resolve, reject) {
        var token;
        try { token = window.BiliNative.httpRequest(method, url, JSON.stringify(headers || {}), body || ''); }
        catch (e) { reject(new Error(String(e && e.message || e))); return; }
        var tries = 0, unknownStreak = 0;
        var timer = setInterval(function () {
          tries++;
          if (S.aiAbort) { clearInterval(timer); reject(new Error('已取消')); return; }
          var st = 'unknown';
          try { st = window.BiliNative.httpStatus(token); } catch (e) { }
          if (st === 'unknown') {
            // 原生侧一直查不到这个任务 -> 桥没接上，别傻等 3 分钟
            unknownStreak++;
            if (unknownStreak > 15) {
              clearInterval(timer);
              reject(new Error('原生接口无响应（httpStatus 一直 unknown）'));
            }
            return;
          }
          unknownStreak = 0;
          if (st === 'running') {
            if (tries > 800) { clearInterval(timer); reject(new Error('接口 120 秒未响应')); }
            return;
          }
          clearInterval(timer);
          try { if (window.BiliNative.clearJob) window.BiliNative.clearJob(token); } catch (e) { }
          if (st.indexOf('ok:') === 0) {
            try { resolve(JSON.parse(st.slice(3))); } catch (e) { reject(new Error('返回无法解析')); }
          } else {
            reject(new Error(String(st).replace(/^err:/, '')));
          }
        }, 150);
      });
    }
    return fetch(url, { method: method, headers: headers || {}, body: body || undefined }).then(function (r) {
      return r.text().then(function (t) { return { status: r.status, body: t }; });
    });
  }

  /** 把页面上还没保存的输入收进来，避免切页/重渲染丢字 */
  function currentAiDraft() {
    var d = loadAiCfg();
    var u = $('aiUrl'), m = $('aiModel'), k = $('aiKey'), a = $('aiAsk');
    if (u) d.url = u.value.trim();
    if (m && m.value !== '__manual') d.model = m.value;
    if (k) d.key = k.value.trim();
    if (a) S.aiAsk = a.value;
    return d;
  }

  function groupSummary() {
    var map = Object.create(null), order = [];
    var assigned = 0;
    S.items.forEach(function (it) {
      var cg = customGroupOf(it);
      if (cg) assigned++;
      var name = cg || it.groupTitle || it.title;
      if (!map[name]) {
        map[name] = { name: name, n: 0, bytes: 0, ms: 0, mixed: false };
        order.push(name);
      }
      var g = map[name];
      g.n++;
      g.bytes += it.bytes || 0;
      g.ms += it.duration || 0;
      if (!cg) g.mixed = true;
    });
    var list = order.map(function (k) { return map[k]; });
    list.sort(function (a, b) { return b.n - a.n || a.name.localeCompare(b.name, 'zh'); });
    return {
      list: list, total: S.items.length, assigned: assigned,
      unassigned: S.items.length - assigned, count: list.length
    };
  }

  function analysisHTML() {
    var gs = groupSummary();
    var h = '<div class="panel">' +
      '<div class="panel-hd"><span>分组分析</span>' +
        '<span class="gc">当前 ' + gs.count + ' 组</span></div>';

    if (!gs.total) {
      return h + '<p class="panel-note">还没有条目，先去「目录」扫描一次。</p></div>';
    }

    h += '<div class="stat-grid">' +
      statBox(gs.count, '分组数') +
      statBox(gs.unassigned, '未归组') +
      statBox(gs.list.length ? gs.list[0].n : 0, '最大组') +
      statBox(gs.count ? (Math.round(gs.total / gs.count * 10) / 10) : 0, '平均每组') +
    '</div>';

    h += '<div class="grp-list">';
    gs.list.slice(0, 12).forEach(function (g) {
      h += '<div class="grp-row"><span class="gn">' + esc(g.name) + '</span>' +
        '<span class="gc">' + g.n + ' 个 · ' + F.formatBytes(g.bytes) + '</span></div>';
    });
    if (gs.list.length > 12) {
      h += '<div class="grp-row"><span class="gn">…还有 ' + (gs.list.length - 12) + ' 组</span></div>';
    }
    h += '</div>';

    h += '<div class="btn-row" style="margin-top:10px">' +
      '<button class="btn ghost" data-act="aigrade">让 AI 看看分组</button></div>' +
      '<pre class="report" id="aiGradeOut" hidden></pre>' +
      '<div class="btn-row" id="aiGradeUse" hidden style="margin-top:8px">' +
        '<button class="btn primary" data-act="useinstr">把建议填进指令</button></div>';

    if (gs.unassigned > 0) {
      h += '<p class="panel-note">还有 ' + gs.unassigned + ' 条没归组，跑一次「开始整理」会把它们一起归进去。</p>';
    } else {
      h += '<p class="panel-note">全部条目都已有归属。想微调就写一句指令，不用重跑两阶段。</p>';
    }
    return h + '</div>';
  }

  function renderAiPage() {
    var cfg = currentAiDraft();
    var base = normBase(cfg.url || 'https://api.deepseek.com/v1');
    var cur = (cfg.model && cfg.model !== '__manual') ? cfg.model : 'deepseek-chat';
    var models = (cfg.models || []).slice();
    if (models.indexOf(cur) < 0) models.unshift(cur);

    var opts = models.map(function (m) {
      return '<option value="' + esc(m) + '"' + (m === cur ? ' selected' : '') + '>' +
        esc(m) + '</option>';
    }).join('') + '<option value="__manual">手动输入…</option>';

    $('pageAi').innerHTML =
      '<div class="page-hd"><h2>AI 整理</h2>' +
        '<p>两阶段：先分出「听」类大组，再把其余按主题细分。合集是整体，不会被拆开。</p></div>' +

      '<div class="panel" id="aiProg" hidden>' +
        '<div class="prog-hd"><span id="aiProgText">准备中…</span>' +
          '<button class="mini" data-act="aicancel">取消</button></div>' +
        '<div class="ai-plan" id="aiPlan"></div>' +
        '<div class="meter"><i></i></div>' +
      '</div>' +

      '<div class="panel">' +
        '<div class="panel-hd"><span>接口</span>' +
          '<button class="mini" data-act="aifetch">获取模型</button></div>' +
        '<label class="field"><span>地址（填到 /v1 即可）</span>' +
          '<input id="aiUrl" placeholder="https://api.deepseek.com/v1" value="' + esc(base) + '"></label>' +
        '<label class="field"><span>模型</span>' +
          '<select id="aiModel">' + opts + '</select></label>' +
        '<label class="field"><span>API Key（只存本机）</span>' +
          '<input id="aiKey" type="password" placeholder="sk-…" value="' + esc(cfg.key || '') + '"></label>' +
        '<p class="panel-note">支持任何 OpenAI 兼容接口。只发送标题，不发文件、不发账号。</p>' +
      '</div>' +

      '<div class="panel">' +
        '<div class="panel-hd"><span>指令</span>' +
          '<span class="gc" id="aiAskHint">' + (S.aiAsk ? '已填写' : '可选') + '</span></div>' +
        '<label class="field"><textarea id="aiAsk" rows="3" ' +
          'placeholder="例如：音乐按歌手拆开；把 C++ 那组改名成 编程">' + esc(S.aiAsk || '') +
        '</textarea></label>' +
        '<div class="btn-row">' +
          '<button class="btn primary" data-act="aigo">开始整理</button>' +
          '<button class="btn ghost" data-act="aiclear">清除归组</button>' +
        '</div>' +
        '<p class="panel-note">填了指令就带上当前分组做局部调整（没提到的保持原样）；不填就是从头整理。</p>' +
      '</div>' +

      analysisHTML();

    var sel = $('aiModel');
    if (sel) {
      sel.addEventListener('change', function () {
        if (sel.value !== '__manual') return;
        var name = prompt('填模型名（例如 deepseek-chat）', cur);
        if (!name) { sel.value = cur; return; }
        var o = document.createElement('option');
        o.value = name; o.textContent = name;
        sel.insertBefore(o, sel.firstChild);
        sel.value = name;
      });
    }

    var ask = $('aiAsk');
    if (ask) {
      ask.addEventListener('input', function () {
        S.aiAsk = ask.value;
        var hint = $('aiAskHint');
        if (hint) hint.textContent = ask.value.trim() ? '已填写' : '可选';
      });
    }

    if (S.aiRunning) {
      var prog = $('aiProg');
      if (prog) prog.hidden = false;
      var pt = $('aiProgText');
      if (pt) pt.textContent = (S.aiLabel || '整理中') + '…';
    }
  }

  /** 让 AI 点评当前分组，并给一条可执行的调整指令 */
  function aiGrade() {
    var cfg = currentAiDraft();
    if (!cfg.url || !cfg.key || !cfg.model) { toast('先在上面填好接口和 Key'); return; }
    saveAiCfg(cfg);          // aiChat 读的是本地配置，先落盘
    var gs = groupSummary();
    if (!gs.count) { toast('还没有分组'); return; }

    var out = $('aiGradeOut');
    if (out) { out.hidden = false; out.textContent = '正在看分组…'; }

    var lines = gs.list.slice(0, 40).map(function (g, i) {
      return (i + 1) + '|' + g.name + '|' + g.n;
    }).join('\n');
    var prompt = '下面是我本地缓存的视频分组（组名|条数）。共 ' + gs.total + ' 条、' +
      gs.count + ' 组，其中 ' + gs.unassigned + ' 条还没归组。\n\n' + lines + '\n\n' +
      '请判断分组是否合理：有没有该合并的、该拆开的、组名看不明白的。\n' +
      '只输出 JSON，不要解释、不要代码块：\n' +
      '{"comment":"3-5 句中文点评","instruction":"一条可以直接执行的分组调整指令"}\n' +
      'instruction 要具体（点名哪些组合并 / 改名 / 拆分），不超过 60 字；不需要调整就留空。';

    aiChat(prompt).then(function (txt) {
      var obj = extractJson(txt) || {};
      var comment = obj.comment || (obj.instruction ? '' : txt) || '（没有返回内容）';
      var instr = obj.instruction || '';
      var el = $('aiGradeOut');
      if (el) {
        el.hidden = false;
        el.textContent = comment + (instr ? '\n\n建议指令：' + instr : '');
      }
      S.aiSuggested = instr;
      var use = $('aiGradeUse');
      if (use) use.hidden = !instr;
    }).catch(function (e) {
      var el = $('aiGradeOut');
      if (el) {
        el.hidden = false;
        el.textContent = '分析失败：' + String((e && e.message) || e) +
          (e && e.raw ? '\n' + e.raw : '');
      }
    });
  }

  /** 从 {base}/models 拉模型名 */
  function fetchModels() {
    var base = normBase($('aiUrl') ? $('aiUrl').value : '');
    var key = ($('aiKey') ? $('aiKey').value : '').trim();
    if (!base || !key) { toast('先填接口地址和 Key'); return; }
    toast('正在获取模型列表…', true);
    httpRequestAsync('GET', base + '/models', { Authorization: 'Bearer ' + key }, '')
      .then(function (res) {
        if (res.status !== 200) {
          var e = new Error('HTTP ' + res.status);
          e.raw = String(res.body || '').slice(0, 300);
          throw e;
        }
        var data = JSON.parse(res.body);
        var list = (data.data || data.models || []).map(function (m) {
          return m && (m.id || m.name || m.model);
        }).filter(Boolean);
        if (!list.length) throw new Error('返回里没有模型');
        list.sort();
        var cfg = loadAiCfg();
        cfg.url = base;
        cfg.key = key;
        cfg.models = list;
        if (list.indexOf(cfg.model) < 0) cfg.model = list[0];
        saveAiCfg(cfg);
        toast('取到 ' + list.length + ' 个模型');
        renderAiPage();
      })
      .catch(function (e) {
        toast('获取失败：' + String(e && e.message || e).slice(0, 60) +
              (e && e.raw ? '（' + e.raw.slice(0, 40) + '）' : ''));
      });
  }

  /** 把条目按「已有合集」切成不可拆的单元 */
  function buildUnits(items) {
    var map = Object.create(null), order = [];
    items.forEach(function (it) {
      var k = it.groupKey || ('one:' + it.id);
      if (!map[k]) {
        map[k] = { key: k, name: it.groupTitle || it.title, items: [] };
        order.push(k);
      }
      map[k].items.push(it);
    });
    return order.map(function (k) {
      var u = map[k];
      u.count = u.items.length;
      u.isColl = u.count > 1;
      u.sample = u.items.slice(0, 2).map(function (x) { return x.title; }).join(' / ');
      return u;
    });
  }

  /** 解析模型返回；返回 { idx: 组名 }，idx 是 units 的下标 */
  function parseGroups(text, unitCount) {
    var parsed = extractJson(text);
    if (!parsed) return { err: '返回里没有 JSON' };

    var raw = parsed.groups || parsed.Groups || parsed['分组'] || parsed['列表'];
    var pairs = [];

    function push(name, list) {
      name = String(name == null ? '' : name).trim().slice(0, 30);
      if (!name || !list) return;
      if (typeof list === 'string') list = list.split(/[^\d]+/).filter(Boolean).map(Number);
      if (!(list instanceof Array)) return;
      var nums = [];
      list.forEach(function (x) {
        var n = null;
        if (typeof x === 'number') n = x;
        else if (typeof x === 'string' && /^\d+$/.test(x.trim())) n = Number(x.trim());
        else if (x && typeof x === 'object') {
          var v = x.index != null ? x.index : (x.id != null ? x.id : x['序号']);
          if (v != null) n = Number(v);
        }
        if (isFinite(n)) nums.push(n);
      });
      if (nums.length) pairs.push([name, nums]);
    }

    if (raw instanceof Array) {
      raw.forEach(function (g) {
        if (g instanceof Array && g.length >= 2) push(g[0], g[1]);
        else if (g && typeof g === 'object') {
          push(g.name || g.title || g['组名'] || g.group,
               g.units || g.items || g.ids || g.list || g['序号'] || g.members);
        }
      });
    } else if (raw && typeof raw === 'object') {
      Object.keys(raw).forEach(function (k) { push(k, raw[k]); });
    } else if (parsed && typeof parsed === 'object') {
      Object.keys(parsed).forEach(function (k) {
        if (k === 'groups') return;
        if (parsed[k] instanceof Array) push(k, parsed[k]);
      });
    }
    if (!pairs.length) return { err: '结构不认识' };

    var hasZero = false, max = 0;
    pairs.forEach(function (p) {
      p[1].forEach(function (n) { if (n === 0) hasZero = true; if (n > max) max = n; });
    });
    var base = hasZero ? 0 : 1;
    if (!hasZero && max > unitCount) base = 0;

    var out = {}, list = [];
    pairs.forEach(function (p) {
      p[1].forEach(function (n) {
        var idx = n - base;
        if (idx >= 0 && idx < unitCount) {
          out[idx] = p[0];
          list.push({ idx: idx, name: p[0] });
        }
      });
    });
    return { assign: out, list: list };
  }

  /** 把 ["1","2"] / "1,2" / [{index:1}] 统一成数字数组 */
  function numList(list) {
    if (typeof list === 'string') list = list.split(/[^\d]+/).filter(Boolean).map(Number);
    if (!(list instanceof Array)) return [];
    var nums = [];
    list.forEach(function (x) {
      var n = null;
      if (typeof x === 'number') n = x;
      else if (typeof x === 'string' && /^\d+$/.test(x.trim())) n = Number(x.trim());
      else if (x && typeof x === 'object') {
        var v = x.index != null ? x.index : (x.id != null ? x.id : x['序号']);
        if (v != null) n = Number(v);
      }
      if (isFinite(n)) nums.push(n);
    });
    return nums;
  }

  /** 编号 0 起还是 1 起，自动判断 */
  function resolveIdx(nums, n) {
    var hasZero = false, max = 0;
    nums.forEach(function (x) { if (x === 0) hasZero = true; if (x > max) max = x; });
    var base = hasZero ? 0 : 1;
    if (!hasZero && max > n) base = 0;
    var out = [];
    nums.forEach(function (x) {
      var i0 = x - base;
      if (i0 >= 0 && i0 < n) out.push(i0);
    });
    return out;
  }

  /** 听类大类名归一：把近义写法收敛到通用名，认不出的就用模型给的名字 */
  function canonBig(name) {
    var n = String(name || '').trim().slice(0, 12);
    if (!n) return '';
    if (/助眠|睡眠|asmr|白噪|放松|冥想|疗愈/i.test(n)) return '助眠';
    if (/英语|听力|english|listening/i.test(n)) return '英语听力';
    if (/音乐|歌|music|伴奏|纯音乐|bgm/i.test(n)) return '音乐';
    if (/播客|podcast|访谈/i.test(n)) return '播客';
    if (/有声书|评书|相声|朗读|读书|故事/i.test(n)) return '有声书';
    if (/电台|广播|新闻|资讯/i.test(n)) return '电台';
    return n;
  }

  /** 阶段 1 返回：{big:[{name, idxs}], rest:[idx]} */
  function parsePhase1(text, unitCount) {
    var parsed = extractJson(text);
    if (!parsed) return { err: '返回里没有 JSON' };

    var bigs = [], buckets = [];
    var rawBig = parsed.big || parsed.groups || parsed['大类'] || parsed['听类'];

    if (rawBig instanceof Array) {
      rawBig.forEach(function (g) {
        if (!g || typeof g !== 'object') return;
        var name = canonBig(g.name || g.title || g['组名']);
        if (!name) return;
        var idxs = resolveIdx(numList(g.units || g.items || g.ids || g.list || g['序号']), unitCount);
        if (idxs.length) buckets.push({ name: name, idxs: idxs });
      });
    } else if (parsed && typeof parsed === 'object') {
      Object.keys(parsed).forEach(function (k) {
        if (k === 'rest' || k === '其它' || k === '其余') return;
        var v = parsed[k];
        if (v instanceof Array) {
          var name = canonBig(k);
          var idxs = resolveIdx(numList(v), unitCount);
          if (name && idxs.length) buckets.push({ name: name, idxs: idxs });
        }
      });
    }
    if (!buckets.length) return { err: '没有识别出听类大组' };

    var covered = {};
    buckets.forEach(function (b) { b.idxs.forEach(function (k) { covered[k] = 1; }); });

    var rest = resolveIdx(numList(parsed.rest || parsed['其它'] || parsed['其余']), unitCount);
    rest = rest.filter(function (k) { return !covered[k]; });
    for (var k = 0; k < unitCount; k++) {
      if (!covered[k] && rest.indexOf(k) < 0) rest.push(k);
    }
    rest.sort(function (a, b) { return a - b; });
    return { buckets: buckets, rest: rest };
  }

  /** 把秒数写成「1 分 20 秒」这种 */
  function fmtEta(sec) {
    sec = Math.max(0, Math.round(sec || 0));
    if (sec < 60) return sec + ' 秒';
    if (sec < 3600) return Math.floor(sec / 60) + ' 分 ' + (sec % 60) + ' 秒';
    return Math.floor(sec / 3600) + ' 小时 ' + Math.floor((sec % 3600) / 60) + ' 分';
  }

  function packUnits(list, maxItems) {
    var out = [], cur = [], n = 0;
    list.forEach(function (u) {
      if (cur.length && n + u.count > maxItems) { out.push(cur); cur = []; n = 0; }
      cur.push(u);
      n += u.count;
    });
    if (cur.length) out.push(cur);
    return out;
  }

  function aiGroupAll() {
    if (S.aiRunning) { toast('正在整理中，请稍候'); return; }
    var cfg = {
      url: normBase($('aiUrl') ? $('aiUrl').value : ''),
      model: ($('aiModel') ? $('aiModel').value : '').trim(),
      key: ($('aiKey') ? $('aiKey').value : '').trim()
    };
    if (!cfg.url || !cfg.key) { toast('接口地址和 Key 都要填'); return; }
    if (!cfg.model || cfg.model === '__manual') { toast('先选一个模型'); return; }
    saveAiCfg(cfg);
    $('detailWrap').hidden = true;

    var items = S.items.slice();
    if (!items.length) { toast('没有可整理的条目'); return; }

    var units = buildUnits(items);          // B 站合集 = 不可拆的单元
    units.forEach(function (u, k) { u.gi = k; });

    var assign = {}, seq = {}, fail = 0, consecFail = 0, lastErr = '', lastRaw = '';
    var ask = ($('aiAsk') ? $('aiAsk').value : '').trim();
    S.aiAbort = false;

    var wd = null;
    function paintPlan() {
      var el = $('aiPlan');
      if (el) el.textContent = S.aiPlan || '';
    }
    function paintProgress() {
      var box = $('aiProg');
      if (box) box.hidden = false;
      var el = $('aiProgText');
      if (!el) return;
      var elapsed = Math.round((Date.now() - (S.aiStart || Date.now())) / 1000);
      var left = '';
      if (S.aiEtaLeft != null) left = ' · 本阶段剩 ' + fmtEta(S.aiEtaLeft);
      else if (S.aiEta) left = ' · 预计 ' + fmtEta(Math.max(0, S.aiEta - elapsed));
      el.textContent = (S.aiLabel || '整理中') + ' · 已归组 ' +
        Object.keys(assign).length + ' 条 · 已用 ' + fmtEta(elapsed) + left;
    }

    function tickLabel(label) {
      S.aiLabel = label;
      S.aiT0 = Date.now();
      paintProgress();
      if (!wd) {
        wd = setInterval(function () {
          if (!S.aiRunning) { clearInterval(wd); wd = null; return; }
          paintProgress();
        }, 1000);
      }
    }

    var PHASE1 = '下面是从 B 站缓存的视频「分组单元」，每行格式：序号|单元名|条数。\n\n' +
      '第一步：判断哪些内容**主要是用来「听」的**（听的比看的多），把它们按大类归成少数几个组。\n' +
      '典型听类：音乐、助眠、英语听力、播客、有声书/评书/相声、电台新闻、纯音频课程……\n' +
      '不局限于这几个，按实际内容判断即可；但大类要**粗**，同类只要一个组' +
      '（音乐就是一个「音乐」组，不要按歌手或专辑再拆；助眠就一个「助眠」组）。\n' +
      '组名优先用通用名：音乐 / 助眠 / 英语听力 / 播客 / 有声书 / 电台，不要自造近义写法。\n' +
      '听类大组总数控制在 1~6 个；拿不准的不要硬归，宁可留在「其余」。\n\n' +
      '其余**以看为主**的内容不要分组，全部列进 rest。\n\n' +
      '只输出 JSON，不要解释、不要代码块：\n' +
      '{"big":[{"name":"音乐","units":[序号]},{"name":"助眠","units":[序号]}]}\n\n' +
      '**只列出属于听类的单元序号即可，不是听类的完全不用写**（程序会自动归入「其余」）；' +
      '同一序号不要重复；拿不准算不算听类的，直接不写。\n\n单元列表：\n';

    var PHASE2 = '下面是从 B 站缓存的视频「分组单元」，每行格式：序号|单元名|条数。\n' +
      '它们都不是「听类」内容，请按「同一部作品 / 同一个学习主题」细分归类。\n\n' +
      '规则：\n' +
      '1. 同一部番剧、同一个课程系列、同一个主题的多集内容，合成一组；\n' +
      '2. **不同主题必须分开**：例如「C++ 学习」和「Python 学习」是两组，' +
      '「中国历史」和「罗马历史」是两组，不同 UP 主的不同课程也是不同组；\n' +
      '3. 不要把学习类全塞进一个「学习」大组，也不要把普通视频全塞进一个「其它」大组；\n' +
      '   组数控制在 5~30 个之间：太少会把不相干的内容挤在一起，太多会碎成一条一组；\n' +
      '   同一个 UP 主的系列课/连续剧优先同组，哪怕标题里没写合集名；\n' +
      '4. 单个视频主题明确就并入相应主题组，实在孤立就用视频标题自成一组；\n' +
      '5. 每个序号出现且只出现一次；组名简短（不超过 12 个字）；\n' +
      '6. **组内顺序要按逻辑排**：有明确集号/期号的按集号从小到大；没有集号的按内容本身的先后' +
      '（历史按年代、课程按由浅入深、系列按发布先后）；实在判断不出就保持它们在列表里的先后。\n\n' +
      '只输出 JSON，不要解释、不要代码块：\n' +
      '{"groups":[{"name":"组名","units":[序号,序号]}]}\n\n单元列表：\n';

    function linesOf(batch, withGroup) {
      return batch.map(function (u, k) {
        return (k + 1) + '|' + u.name + '|' + u.count +
          (withGroup ? '|' + (currentGroupOf(u) || '未分组') : '');
      }).join('\n');
    }

    function callModel(prompt) {
      var body = JSON.stringify({
        model: cfg.model || 'deepseek-chat',
        temperature: 0.2,
        messages: [{ role: 'user', content: prompt }]
      });
      var attempt = 0;
      function once() {
        return httpRequestAsync('POST', cfg.url + '/chat/completions',
                                { Authorization: 'Bearer ' + cfg.key }, body).then(function (res) {
          if ((res.status === 429 || res.status >= 500) && attempt === 0) {
            attempt++;
            return new Promise(function (r) { setTimeout(r, 1500); }).then(once);
          }
          return res;
        });
      }
      return once().then(function (res) {
        if (res.status !== 200) {
          var e = new Error('HTTP ' + res.status);
          e.raw = String(res.body || '').slice(0, 1200);
          throw e;
        }
        var data;
        try { data = JSON.parse(res.body); } catch (e2) { throw new Error('接口返回不是 JSON'); }
        var msg = data.choices && data.choices[0] && data.choices[0].message;
        var c = msg && msg.content;
        if (c instanceof Array) c = c.map(function (x) { return (x && (x.text || '')) || ''; }).join('');
        if ((!c || !String(c).trim()) && msg && msg.reasoning_content) c = msg.reasoning_content;
        return c;
      });
    }

    S.aiRunning = true;
    S.aiStart = Date.now();
    S.aiT0 = Date.now();
    S.aiEta = 0;
    S.aiEtaLeft = null;
    S.aiPlan = '';
    S.aiLabel = '准备中';
    var prog0 = $('aiProg');
    if (prog0) prog0.hidden = false;

    // 先让 AI 根据规模给执行计划，再按计划跑；AI 规划失败就用默认值
    var CONC = 3;          // 同时跑几批
    var BATCH1 = 120;      // 第一阶段每批单元数
    var BATCH2 = 100;      // 第二阶段每批单元数

    /**
     * 执行计划本地算，不再让模型规划。
     * 之前每次都问模型 concurrency/batchSize，示例里又写了 3，结果永远是「三路并发」，
     * 还白花一次请求。这些参数本来就该由规模决定，直接算更准也更快。
     */
    function planTask() {
      var totalItems = units.reduce(function (n, u) { return n + u.count; }, 0);
      var batches = Math.max(1, Math.ceil(units.length / 120));

      // 规模越大并发越高，但不超过 4；单元很少时单路更稳
      CONC = units.length < 12 ? 1 : units.length < 60 ? 2 : units.length < 200 ? 3 : 4;
      BATCH1 = totalItems > 4000 ? 150 : totalItems > 1500 ? 130 : 110;
      BATCH2 = Math.max(50, Math.round(BATCH1 * 0.8));

      // 粗估：每批 8~14 秒，取中间值
      S.aiEta = Math.round(batches * 11 / CONC);
      S.aiPlan = '本地计划：并发 ' + CONC + ' 路 · 每批 ' + BATCH1 +
        ' 个单元 · 约 ' + fmtEta(S.aiEta) + '（' + units.length + ' 单元 / ' + totalItems + ' 条）';
      paintPlan();
      return Promise.resolve();
    }

    /* ---- 按指令调整：带上当前分组，让模型局部改 ---- */
    function currentGroupOf(u) {
      var cnt = {}, best = '', n = 0;
      u.items.forEach(function (it) {
        var g = customGroupOf(it);
        if (!g) return;
        cnt[g] = (cnt[g] || 0) + 1;
        if (cnt[g] > n) { n = cnt[g]; best = g; }
      });
      return best;
    }

    function applyList(batch, list) {
      var pos = {};
      list.forEach(function (e) {
        var u = batch[e.idx];
        if (!u) return;
        var pIdx = pos[e.name] == null ? 0 : pos[e.name] + 1;
        pos[e.name] = pIdx;
        u.items.slice().sort(function (a, b) {
          return (a.orderIndex || 0) - (b.orderIndex || 0);
        }).forEach(function (it, ii) {
          assign[it.id] = e.name;
          seq[it.id] = pIdx * 1000 + ii;
        });
      });
    }

    /** 并发执行批次；apply 返回 {err} 视为解析失败 */
    function runBatches(batches, prompt, lineFn, apply, label, onDone) {
      var n = batches.length;
      var i = 0, active = 0, finished = 0, ended = false;
      var phaseT0 = Date.now();

      function end() { if (!ended) { ended = true; onDone(); } }

      function pump() {
        if (S.aiAbort || fail >= 4) i = n;
        while (active < CONC && i < n) {
          (function (batch) {
            active++;
            callModel(prompt + lineFn(batch)).then(function (content) {
              var r = apply(batch, content);
              if (r && r.err) {
                var e = new Error('解析失败：' + r.err);
                e.raw = String(content || '（空）').slice(0, 1200);
                throw e;
              }
            }).catch(function (e) {
              fail++;
              lastErr = String((e && e.message) || e);
              if (e && e.raw) lastRaw = e.raw;
            }).then(function () {
              active--;
              finished++;
              // 按实测速度修正剩余时间，比 AI 的静态估计更准
              if (finished > 0 && finished < n) {
                var rate = (Date.now() - phaseT0) / finished;
                S.aiEtaLeft = Math.max(0, Math.round((n - finished) * rate / 1000));
              } else {
                S.aiEtaLeft = null;
                S.aiEta = 0;      // 本阶段结束，别再把计划的静态估时当倒计时显示
              }
              tickLabel(label + ' ' + finished + '/' + n + ' 批 · 并发 ' + CONC);
              pump();
            });
          })(batches[i++]);
        }
        if (active === 0 && i >= n) end();
      }

      if (!n) { end(); return; }
      pump();
    }

    var restSet = {}, restOrder = [];

    function phase1Apply(batch, content) {
      var r = parsePhase1(content, batch.length);
      if (r.err) return r;
      r.buckets.forEach(function (bk) {
        bk.idxs.forEach(function (k, pos) {
          var u = batch[k];
          if (!u) return;
          u.items.slice().sort(function (a, b) {
            return (a.orderIndex || 0) - (b.orderIndex || 0);
          }).forEach(function (it, ii) {
            assign[it.id] = bk.name;
            seq[it.id] = pos * 1000 + ii;
          });
        });
      });
      r.rest.forEach(function (k) {
        var u = batch[k];
        if (u && !restSet[u.gi]) { restSet[u.gi] = 1; restOrder.push(u); }
      });
      return r;
    }

    function phase2Apply(batch, content) {
      var r = parseGroups(content, batch.length);
      if (r.err) return r;
      applyList(batch, r.list);
      return r;
    }

    // ---- 先规划（AI 决定并发数与批量，并给出预计耗时），再执行
    planTask().then(function () {
    if (S.aiAbort) { finishAi(); return; }

    // ---- 有指令：只输出「改动」，不重排整表
    if (ask) {
      runInstruction(ask);
      return;
    }

    function applyDiff(o) {
      var n = 0;

      // 组改名：整组一起改，不用逐个 move
      (o.renames || []).forEach(function (r) {
        var from = String((r && r.from) || '').trim();
        var to = String((r && r.to) || '').trim().slice(0, 24);
        if (!from || !to || from === to) return;
        // 改名要覆盖「库里已有的分组」，不能只看本次 assign（否则只改了刚 move 的那几条）
        Object.keys(S.marks).forEach(function (id) {
          var mk = S.marks[id];
          if (!mk || mk.group !== from) return;
          var cur = assign[id] !== undefined ? assign[id] : from;
          if (cur !== from) return;
          assign[id] = to;
          if (mk.gseq != null && seq[id] == null) seq[id] = mk.gseq;
          n++;
        });
      });

      (o.moves || o.changes || []).forEach(function (m) {
        if (!m) return;
        var idx = parseInt(m.u != null ? m.u : m.unit, 10) - 1;
        var name = String(m.g || m.group || '').trim().slice(0, 24);
        var u = units[idx];
        if (!u || !name) return;
        var base = 1000 + n * 20;
        u.items.slice().sort(function (a, b) {
          return (a.orderIndex || 0) - (b.orderIndex || 0);
        }).forEach(function (it, ii) {
          assign[it.id] = name;
          seq[it.id] = base + ii;
        });
        n++;
      });
      return n;
    }

    function runInstruction(askText) {
      var lines = units.map(function (u, i) {
        return (i + 1) + '|' + u.name + '|' + u.count + '|' + (currentGroupOf(u) || '未分组');
      });

      // 分块，每块 220 行，避免上下文过长；序号保持全局
      var chunks = [], cur = [];
      lines.forEach(function (ln) {
        cur.push(ln);
        if (cur.length >= 220) { chunks.push(cur); cur = []; }
      });
      if (cur.length) chunks.push(cur);

      var total = chunks.length;
      var done = 0, changed = 0;

      var head = '你在维护一份**已有**的分组表，只输出需要改动的单元，不要重排整表。\n' +
        '用户这次的调整要求：' + askText + '\n\n' +
        '硬性规则：\n' +
        '1. 不要重新输出整张表。没有列出的单元一律保持原分组，不要动它。\n' +
        '2. 只是组改名 → 用 renames，不要逐个 move。\n' +
        '3. 只有确实需要换组的单元才写进 moves。\n' +
        '4. 组名不超过 12 个字。\n' +
        '5. 不需要任何改动就输出 {"moves":[],"renames":[]}。\n\n' +
        '单元表（序号|单元名|条数|当前分组）：\n';

      var tail = '\n\n只输出 JSON，不要解释、不要代码块：\n' +
        '{"moves":[{"u":序号,"g":"新组名"}],"renames":[{"from":"旧组名","to":"新组名"}]}';

      S.aiLabel = '按指令调整…';
      paintProgress();

      function finishLocal() {
        S.aiRunning = false;
        S.aiAbort = false;
        if (wd) { clearInterval(wd); wd = null; }
        var prog = $('aiProg');
        if (prog) prog.hidden = true;
        if (!changed && fail) {
          // 失败时走和全量整理一样的报告面板，别只弹一句 toast
          applyAiAssign(assign, fail, units.length, lastErr, lastRaw, 0, units.length, seq);
          return;
        }
        if (!changed) { toast('指令没有产生改动'); return; }
        applyAiAssign(assign, fail, units.length, lastErr, lastRaw, 0, units.length, seq);
      }

      function step() {
        if (S.aiAbort || !chunks.length) { finishLocal(); return; }
        var chunk = chunks.shift();
        callModel(head + chunk.join('\n') + tail).then(function (txt) {
          var o = extractJson(txt);
          if (!o || (!o.moves && !o.changes && !o.renames)) throw new Error('解析失败');
          changed += applyDiff(o);
        }).catch(function (e) {
          fail++;
          lastErr = String((e && e.message) || e);
          if (e && e.raw) lastRaw = e.raw;
        }).then(function () {
          done++;
          tickLabel('调整 ' + done + '/' + total + ' 批');
          step();
        });
      }
      step();
    }

    // ---- 两阶段
    runBatches(packUnits(units, BATCH1), PHASE1,
      function (b) { return linesOf(b, false); },
      phase1Apply, '分类', function () {
        if (S.aiAbort || !restOrder.length) { finishAi(); return; }
        runBatches(packUnits(restOrder, BATCH2), PHASE2,
          function (b) { return linesOf(b, false); },
          phase2Apply, '细分', finishAi);
      });
    });   // planTask

    function finishAi() {
      S.aiRunning = false;
      S.aiAbort = false;
      if (wd) { clearInterval(wd); wd = null; }
      var prog = $('aiProg');
      if (prog) prog.hidden = true;
      var covered = units.filter(function (u) {
        return u.items.some(function (it) { return assign[it.id]; });
      }).length;
      applyAiAssign(assign, fail, units.length, lastErr, lastRaw,
                    units.length - covered, units.length, seq);
    }
  }

  /* ================= 推荐 ================= */

  function recGroupOf(it) {
    var mk = S.marks[it.id];
    if (mk && mk.group) return mk.group;
    return it.groupTitle || it.title;
  }

  function recStarted(it) {
    var mk = S.marks[it.id] || EMPTY;
    if (mk.done) return true;
    var pr = S.progress[it.id];
    if (pr && pr.dur && pr.pos / pr.dur > 0.03 && !pr.finished) return true;
    var w = S.watch[it.id];
    return !!(w && (w.ms > 20000 || w.n > 0));
  }

  /** 横滑大卡：封面在上、标题在下，更接近主流推荐页 */
  function recBigCard(it, reason, extra) {
    var pr = S.progress[it.id];
    var pct = (pr && pr.dur) ? Math.min(100, pr.pos / pr.dur * 100) : 0;
    var hue = hueFor(it.id);
    var img = coverHTML(it, hue);
    var hasSub = it.subTitle && it.subTitle !== it.title;
    var mainTitle = hasSub ? it.subTitle : it.title;
    var sub = hasSub ? it.title : '';
    return '<button class="rec-big" data-recid="' + esc(it.id) + '">' +
      '<div class="rec-big-thumb" style="background:linear-gradient(135deg,hsl(' + hue + ' 62% var(--ph-l1)),hsl(' + hue + ' 52% var(--ph-l2)))">' +
        '<span class="rec-ph" style="color:hsl(' + hue + ' 45% var(--ph-fg))">' + esc(firstChars(it.title)) + '</span>' +
        img +
        '<span class="rec-big-tag">' + esc(reason) + '</span>' +
        (pct > 1 ? '<span class="rec-prog"><i style="width:' + pct.toFixed(1) + '%"></i></span>' : '') +
      '</div>' +
      '<b class="rec-big-title">' + esc(mainTitle) + '</b>' +
      '<small class="rec-big-sub">' + esc(sub || (it.owner || '')) + '</small>' +
      (extra ? '<span class="rec-big-extra">' + extra + '</span>' : '') +
    '</button>';
  }

  function recCardHTML(it, reason, extra) {
    var pr = S.progress[it.id];
    var pct = (pr && pr.dur) ? Math.min(100, pr.pos / pr.dur * 100) : 0;
    var hue = hueFor(it.id);
    var img = coverHTML(it, hue);
    var hasSub = it.subTitle && it.subTitle !== it.title;
    var mainTitle = hasSub ? it.subTitle : it.title;
    var sub = hasSub ? it.title : '';
    return '<button class="rec-card" data-recid="' + esc(it.id) + '">' +
      '<div class="rec-thumb" style="background:linear-gradient(135deg,hsl(' + hue + ' 62% var(--ph-l1)),hsl(' + hue + ' 52% var(--ph-l2)))">' +
        '<span class="rec-ph" style="color:hsl(' + hue + ' 45% var(--ph-fg))">' + esc(firstChars(it.title)) + '</span>' +
        img +
        (pct > 1 ? '<span class="rec-prog"><i style="width:' + pct.toFixed(1) + '%"></i></span>' : '') +
      '</div>' +
      '<div class="rec-body">' +
        '<span class="rec-reason">' + esc(reason) + '</span>' +
        '<b class="rec-title">' + esc(mainTitle) + '</b>' +
        (sub ? '<small class="rec-sub">' + esc(sub) + '</small>' : '') +
        '<span class="rec-meta">' + [it.owner ? esc(it.owner) : '', F.formatDuration(it.duration), F.formatBytes(it.bytes)]
          .filter(Boolean).join(' · ') + '</span>' +
        (extra ? '<span class="rec-extra">' + extra + '</span>' : '') +
      '</div>' +
      '<svg class="rec-chev"><use href="#i-chevron"/></svg>' +
    '</button>';
  }

  function renderRecPage() {
    var box = $('pageRec');
    if (!box) return;

    var h = '<div class="page-hd"><h2>推荐</h2>' +
      '<p>根据最近的观看记录，从你自己的缓存里挑的。不上传、不联网。</p></div>';

    h += '<button class="ai-rec-entry" data-act="airec">' +
      '<span class="ai-rec-ico"><svg><use href="#i-spark"/></svg></span>' +
      '<span class="ai-rec-txt"><b>AI 推荐</b><small>分析你的观看口味，找值得收藏的新内容</small></span>' +
      '<svg class="rec-chev"><use href="#i-chevron"/></svg>' +
    '</button>';

    if (!S.items.length) {
      box.innerHTML = h + '<div class="panel"><p class="panel-note">还没有扫描到缓存视频，先去「目录」扫一下。</p></div>';
      return;
    }

    var used = Object.create(null);
    var taken = function (id) { if (used[id]) return true; used[id] = 1; return false; };

    // 1) 继续看：有进度、没看完
    var cont = [];
    S.items.forEach(function (it) {
      var pr = S.progress[it.id];
      if (!pr || !pr.dur || pr.finished) return;
      var pct = pr.pos / pr.dur * 100;
      if (pct < 3 || pct > 96) return;
      // pr.pos / pr.dur 是秒，格式化要毫秒
      cont.push({ it: it, pct: pct, at: pr.at || 0, left: Math.max(0, pr.dur - pr.pos) * 1000 });
    });
    cont.sort(function (a, b) { return b.at - a.at; });

    // 2) 合集续看：看过一部分、还有没看的
    var byGroup = Object.create(null);
    S.items.forEach(function (it) {
      var g = recGroupOf(it);
      (byGroup[g] = byGroup[g] || []).push(it);
    });
    var series = [];
    Object.keys(byGroup).forEach(function (g) {
      var list = byGroup[g].slice().sort(function (a, b) { return (a.orderIndex || 0) - (b.orderIndex || 0); });
      if (list.length < 2) return;
      var watched = list.filter(recStarted).length;
      if (watched === 0 || watched === list.length) return;
      var next = null;
      for (var i = 0; i < list.length; i++) { if (!recStarted(list[i])) { next = list[i]; break; } }
      if (next) {
        var last = 0;
        list.forEach(function (x) { var w = S.watch[x.id]; if (w && w.at > last) last = w.at; });
        series.push({ g: g, next: next, watched: watched, total: list.length, at: last });
      }
    });
    series.sort(function (a, b) { return b.at - a.at; });

    // 3) 换个口味：挑最近最少看的分组里的没看过的
    var gms = Object.create(null);
    Object.keys(S.watch).forEach(function (id) {
      var it = byId[id]; if (!it) return;
      var g = recGroupOf(it);
      gms[g] = (gms[g] || 0) + (S.watch[id].ms || 0);
    });
    var fresh = [];
    Object.keys(byGroup).forEach(function (g) {
      if ((gms[g] || 0) > 0) return;
      if (byGroup[g].some(recStarted)) return;        // 组里只要动过就不算「换口味」
      byGroup[g].forEach(function (it) {
        var mk = S.marks[it.id] || EMPTY;
        if (!recStarted(it) && !mk.star) fresh.push(it);
      });
    });
    fresh.sort(function (a, b) {
      var ma = S.marks[a.id] || EMPTY, mb = S.marks[b.id] || EMPTY;
      return (mb.star ? 1 : 0) - (ma.star ? 1 : 0);
    });

    // 4) 收藏未看
    var starred = S.items.filter(function (it) {
      var mk = S.marks[it.id] || EMPTY;
      return mk.star && !recStarted(it);
    });

    var sections = 0;

    if (cont.length) {
      sections++;
      h += '<section class="rec-sec"><div class="rec-hd"><b>继续看</b><span>' + cont.length + ' 个看到一半</span></div>' +
        '<div class="rec-scroll">';
      cont.slice(0, 6).forEach(function (x) {
        if (taken(x.it.id)) return;
        h += recBigCard(x.it, '看到 ' + Math.round(x.pct) + '%',
          '<span class="rec-left">还剩 ' + F.formatDuration(x.left) + '</span>');
      });
      h += '</div></section>';
    }

    if (series.length) {
      sections++;
      h += '<section class="rec-sec"><div class="rec-hd"><b>接着看合集</b><span>从上次断的地方继续</span></div>' +
        '<div class="rec-scroll">';
      series.slice(0, 6).forEach(function (x) {
        if (taken(x.next.id)) return;
        h += recBigCard(x.next, '已看 ' + x.watched + '/' + x.total + ' 集', '');
      });
      h += '</div></section>';
    }

    if (starred.length) {
      sections++;
      h += '<section class="rec-sec"><div class="rec-hd"><b>收藏还没看</b><span>' + starred.length + ' 个</span></div>';
      starred.slice(0, 5).forEach(function (it) {
        if (taken(it.id)) return;
        h += recCardHTML(it, '收藏未看', '');
      });
      h += '</section>';
    }

    if (fresh.length) {
      sections++;
      h += '<section class="rec-sec"><div class="rec-hd"><b>换个口味</b><span>这些分组你还没怎么看过</span></div>';
      fresh.slice(0, 5).forEach(function (it) {
        if (taken(it.id)) return;
        h += recCardHTML(it, '换换口味', '');
      });
      h += '</section>';
    }

    if (!sections) {
      // 完全没记录：给几个随机的「随便看看」
      var pool = S.items.slice().sort(function () { return Math.random() - 0.5; }).slice(0, 3);
      h += '<div class="panel"><p class="panel-note">还没有观看记录，先随便挑几个看看；看得越多，推荐越准。</p></div>' +
        '<section class="rec-sec"><div class="rec-hd"><b>随便看看</b><span>随机</span></div>';
      pool.forEach(function (it) { h += recCardHTML(it, '随机推荐', ''); });
      h += '</section>';
    }

    box.innerHTML = h;
  }

  /* ================= AI 推荐（联网） ================= */

  var aiRecState = { busy: false, items: null, err: '', at: 0, note: '' };

  function openAiRec() {
    var w = $('aiRecWrap');
    if (!w) return;
    w.hidden = false;
    renderAiRecSheet();
  }

  function closeAiRec() { var w = $('aiRecWrap'); if (w) w.hidden = true; }

  function renderAiRecSheet() {
    var box = $('aiRecSheet');
    if (!box) return;
    var cfg = loadAiCfg();

    var h = '<div class="ai-rec-hd">' +
      '<div><h3>AI 推荐</h3><p>根据你的观看画像，让 AI 推荐值得收藏的新内容，并给出搜索关键词。</p></div>' +
      '<button class="ai-rec-x" data-close aria-label="关闭">×</button></div>';

    if (!cfg.key) {
      h += '<div class="panel"><p class="panel-note">还没有配置 AI 接口。先在「整理」页填接口地址、模型和 Key，' +
        'AI 推荐才能联网分析。</p>' +
        '<div class="btn-row" style="margin-top:10px">' +
        '<button class="btn primary" data-act="aireccfg">去配置</button></div></div>';
      box.innerHTML = h;
      return;
    }

    if (aiRecState.busy) {
      h += '<div class="ai-rec-loading"><div class="spinner"></div><p>正在分析你的口味并搜索…</p>' +
        '<span>一般需要 10~30 秒</span></div>';
      box.innerHTML = h;
      return;
    }

    if (aiRecState.err) {
      h += '<div class="panel danger"><div class="panel-hd"><span>推荐失败</span></div>' +
        '<p class="panel-note">' + esc(aiRecState.err) + '</p>' +
        '<div class="btn-row" style="margin-top:10px">' +
        '<button class="btn primary" data-act="airecgen">重试</button>' +
        '<button class="btn plain" data-act="airecclose">关闭</button></div></div>';
      box.innerHTML = h;
      return;
    }

    if (aiRecState.items && aiRecState.items.length) {
      h += '<div class="ai-rec-meta">' + esc(aiRecState.note || '') +
        '<span>' + new Date(aiRecState.at).toLocaleString('zh-CN', { hour12: false }).slice(5, 16) + '</span></div>';
      h += '<div class="ai-rec-list">';
      aiRecState.items.forEach(function (it, i) {
        h += '<article class="ai-rec-item">' +
          '<div class="ai-rec-no">' + (i + 1) + '</div>' +
          '<div class="ai-rec-body">' +
            '<div class="ai-rec-title">' + esc(it.title || '') +
              (it.type ? '<span class="ai-rec-type">' + esc(it.type) + '</span>' : '') + '</div>' +
            (it.up ? '<div class="ai-rec-up">' + esc(it.up) + '</div>' : '') +
            '<p class="ai-rec-reason">' + esc(it.reason || '') + '</p>' +
            '<div class="ai-rec-btns">' +
              '<button class="btn tiny primary" data-act="airecsearch" data-kw="' + esc(it.keyword || it.title || '') + '">去 B 站 App 搜</button>' +
              '<button class="btn tiny plain" data-act="aireccopy" data-kw="' + esc(it.keyword || it.title || '') + '">复制关键词</button>' +
            '</div>' +
          '</div></article>';
      });
      h += '</div>';
      h += '<div class="btn-row" style="margin-top:12px">' +
        '<button class="btn primary" data-act="airecgen">换一批</button>' +
        '<button class="btn plain" data-act="airecclose">收起</button></div>';
    } else {
      h += '<div class="panel"><p class="panel-note">AI 会先读你的观看记录（常看类型、最近在看、收藏未看、平均观看时长），' +
        '再推荐 6 个你还没看过、值得收藏的内容，并给出搜索关键词。</p>' +
        '<div class="btn-row" style="margin-top:12px">' +
        '<button class="btn primary" data-act="airecgen">生成推荐</button></div></div>';
    }

    box.innerHTML = h;
  }

  /** 把本地观看数据整理成一段「口味画像」 */
  function buildTasteProfile() {
    var now = Date.now(), D30 = 30 * 86400000;
    var totalMs = 0, recentMs = 0, names = {};
    var groupMs = Object.create(null);
    var recent = [];

    S.items.forEach(function (it) {
      var w = S.watch[it.id];
      if (!w) return;
      totalMs += w.ms || 0;
      if ((w.at || 0) > now - D30) recentMs += w.ms || 0;
      var g = recGroupOf(it);
      groupMs[g] = (groupMs[g] || 0) + (w.ms || 0);
      names[it.id] = it.subTitle && it.subTitle !== it.title ? (it.groupTitle || it.title) + ' · ' + it.subTitle : it.title;
      recent.push({ id: it.id, at: w.at || 0, title: names[it.id] });
    });

    // 已删除缓存的观看记录也算口味
    Object.keys(S.watch).forEach(function (id) {
      if (byId[id]) return;
      var w = S.watch[id];
      totalMs += w.ms || 0;
      if ((w.at || 0) > now - D30) recentMs += w.ms || 0;
      var m = S.meta[id] || {};
      recent.push({ id: id, at: w.at || 0, title: m.s || m.t || '已删除的缓存' });
    });

    var top = Object.keys(groupMs).sort(function (a, b) { return groupMs[b] - groupMs[a]; })
      .slice(0, 5).map(function (g) {
        var cnt = S.items.filter(function (it) { return recGroupOf(it) === g; }).length;
        return g + '（' + Math.round(groupMs[g] / 60000) + ' 分钟 / ' + cnt + ' 个）';
      });

    var starN = S.items.filter(function (it) { return (S.marks[it.id] || EMPTY).star; }).length;
    var sess = (S.sessions || []).filter(function (x) { return x && x.ms > 0; });
    var avg = sess.length ? Math.round(sess.reduce(function (a, x) { return a + x.ms; }, 0) / sess.length / 60000) : 0;

    recent.sort(function (a, b) { return b.at - a.at; });
    var recentTitles = [];
    recent.forEach(function (r) {
      if (recentTitles.indexOf(r.title) >= 0) return;
      if (recentTitles.length < 10) recentTitles.push(r.title);
    });

    var lines = [];
    lines.push('共缓存 ' + S.items.length + ' 个视频；累计观看 ' + Math.round(totalMs / 60000) + ' 分钟，最近 30 天 ' + Math.round(recentMs / 60000) + ' 分钟。');
    lines.push('常看分组：' + (top.length ? top.join('；') : '（还没有明显偏好）'));
    lines.push('最近在看：' + (recentTitles.length ? recentTitles.join('；') : '（暂无）'));
    lines.push('收藏未看：' + starN + ' 个' + (avg ? '；平均每次连续观看 ' + avg + ' 分钟' : ''));
    return lines.join('\n');
  }

  function aiRecommend() {
    if (aiRecState.busy) return;
    var cfg = loadAiCfg();
    if (!cfg.key) { renderAiRecSheet(); return; }
    aiRecState.busy = true;
    aiRecState.err = '';
    renderAiRecSheet();

    var profile = buildTasteProfile();
    var prompt = '你是一个 B 站内容推荐官。下面是一个人的观看画像。\n\n' +
      profile + '\n\n' +
      '请推荐 6 个他可能喜欢、但**还没看过**的 B 站视频或 UP 主。\n' +
      '要求：\n' +
      '1. 必须贴合画像里的口味（题材、UP 主、时长偏好），不要泛泛推荐热门。\n' +
      '2. 不要推荐画像「最近在看」里出现过的内容。\n' +
      '3. 每项给出：title（视频/节目名）、up（UP 主）、keyword（用于 B 站搜索的关键词，精确一点）、reason（一句话说明为什么适合他）、type（续作/同UP/同题材/换口味 之一）。\n' +
      '4. 按推荐度排序，输出 6 个。\n' +
      '只输出 JSON，不要解释、不要代码块：\n' +
      '{"items":[{"title":"","up":"","keyword":"","reason":"","type":""}]}';

    aiChat(prompt).then(function (txt) {
      var o = extractJson(txt);
      var arr = (o && (o.items || o.list || o.recommendations)) || null;
      if (!arr || !arr.length) throw new Error('模型没有返回可用的推荐');
      aiRecState.items = arr.slice(0, 8).map(function (x) {
        return {
          title: String(x.title || x.name || '').slice(0, 80),
          up: String(x.up || x.author || '').slice(0, 40),
          keyword: String(x.keyword || x.query || x.title || '').slice(0, 60),
          reason: String(x.reason || '').slice(0, 120),
          type: String(x.type || '').slice(0, 8),
        };
      }).filter(function (x) { return x.title; });
      aiRecState.at = Date.now();
      aiRecState.note = '基于 ' + S.items.length + ' 个缓存视频的观看记录';
      aiRecState.busy = false;
      renderAiRecSheet();
    }).catch(function (e) {
      aiRecState.busy = false;
      aiRecState.err = String((e && e.message) || e) + (e && e.raw ? '\n' + String(e.raw).slice(0, 300) : '');
      renderAiRecSheet();
    });
  }

  function openBiliSearch(kw) {
    var q = kw || '';
    // 优先拉起 B 站 App 内的搜索（原生会按国内版/国际版依次尝试）
    try {
      if (window.BiliNative && window.BiliNative.openBiliSearch) {
        window.BiliNative.openBiliSearch(q);
        return;
      }
    } catch (e) { /* ignore */ }
    // 网页版兜底
    var url = 'https://search.bilibili.com/all?keyword=' + encodeURIComponent(q);
    try {
      if (window.BiliNative && window.BiliNative.openUrl) { window.BiliNative.openUrl(url); return; }
    } catch (e) { /* ignore */ }
    try { window.open(url, '_blank'); } catch (e) { /* ignore */ }
  }

  function copyKeyword(kw) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(kw).then(function () { toast('已复制：' + kw); })
        .catch(function () { toast('复制失败'); });
    } else {
      toast('可长按文字复制');
    }
  }

  function onAiRecClick(act, btn) {
    if (act === 'airecgen') { aiRecommend(); return; }
    if (act === 'airecclose') { closeAiRec(); return; }
    if (act === 'aireccfg') { closeAiRec(); switchTab('ai'); return; }
    if (act === 'airecsearch') { openBiliSearch(btn.getAttribute('data-kw')); return; }
    if (act === 'aireccopy') { copyKeyword(btn.getAttribute('data-kw')); return; }
  }

  function refreshAiAnalysis() {
    if (S.tab !== 'ai') return;
    var box = $('pageAi');
    if (!box) return;
    // 只换分析卡片，避免把用户正在编辑的输入框冲掉
    var panel = box.querySelectorAll('.panel');
    var last = panel[panel.length - 1];
    if (last && last.querySelector('[data-act="aigrade"]')) {
      last.outerHTML = analysisHTML();
    }
  }

  function applyAiAssign(assign, fail, total, lastErr, lastRaw, skipped, unitTotal, seq) {
    var ids = Object.keys(assign);
    if (!ids.length) {
      var body = '共 ' + total + ' 批请求，失败 ' + fail + ' 批\n';
      if (lastErr) body += '\n最后错误：' + lastErr + '\n';
      if (lastRaw) body += '\n模型原始返回：\n' + lastRaw;
      var hint;
      if (/^HTTP 401|^HTTP 403/.test(lastErr)) hint = 'Key 不对或没有权限。';
      else if (/^HTTP 404/.test(lastErr)) hint = '接口地址不对，检查是不是漏了 /chat/completions。';
      else if (/^HTTP 4/.test(lastErr)) hint = '请求被接口拒绝，多半是模型名写错或余额不足。';
      else if (/^HTTP 5/.test(lastErr)) hint = '接口服务端出错，稍后再试。';
      else if (/超时|timeout/i.test(lastErr)) hint = '请求超时，检查网络（有些接口需要代理）。';
      else if (/原生接口无响应|job-lost|httpStatus/i.test(lastErr)) {
        hint = '应用内置的请求通道没接上（不是你网络的问题）。升级到 3.0.3 后已换成文件通道；' +
               '还失败就把这段发我。';
      }
      else if (/UnknownHost|无法解析|nodename|EAI_|getaddrinfo/i.test(lastErr)) {
        hint = '域名解析失败：接口地址可能写错（比如多了空格/路径），或当前网络 DNS 有问题。';
      }
      else if (/Connection refused|ECONNREFUSED|Failed to connect|connect timed out|SSL/i.test(lastErr)) {
        hint = '连不上服务器：确认接口地址能在手机浏览器打开，注意有些接口需要代理。';
      }
      else if (/解析失败|JSON/.test(lastErr)) hint = '模型没按约定格式返回。换个更强的模型试试，或把下面这段发我，我加兼容。';
      else hint = '把下面的内容发我，我看下是哪一步断的。';
      $('toast').classList.remove('show');
      showReport('AI 没有给出可用的分组', body, hint);
      return;
    }
    var names = {};
    var recs = ids.map(function (id) {
      var mk = ensureMark(id);
      mk.group = assign[id];
      if (seq && seq[id] != null) mk.gseq = seq[id];
      else delete mk.gseq;
      mk.updatedAt = Date.now();
      names[mk.group] = 1;
      return mk;
    });
    g.DB.puts('marks', recs).then(function () {
      S.groupBy = 'custom';
      $('selGroup').value = 'custom';
      savePrefs();
      render();
      toast('已归入 ' + Object.keys(names).length + ' 个分组' +
            (skipped ? '，' + skipped + ' 个单元未归类' : '') +
            (fail ? '（' + fail + ' 批失败）' : ''));
      refreshAiAnalysis();
    });
  }

  function clearCustomGroups() {
    var changed = [];
    Object.keys(S.marks).forEach(function (id) {
      var mk = S.marks[id];
      if (mk && mk.group) {
        delete mk.group;
        delete mk.gseq;
        mk.updatedAt = Date.now();
        changed.push(mk);
      }
    });
    if (!changed.length) { toast('还没有自定义分组'); return; }
    g.DB.puts('marks', changed).then(function () {
      render();
      toast('已清除 ' + changed.length + ' 条的归组');
    });
  }

  /* ================= 底部导航 / 目录 / 统计 ================= */

  var PAGES = { list: 'pageList', rec: 'pageRec', dir: 'pageDir', ai: 'pageAi', stats: 'pageStats', more: 'pageMore' };
  var TAB_SUB = {
    list: '离线片库 · 整理 B 站缓存视频',
    rec: '根据观看记录挑的',
    dir: '缓存目录与清理',
    ai: 'AI 分组 · 分组分析',
    stats: '观看统计',
    more: '导出 · 外观 · 诊断'
  };

  function setTab(name) {
    if (!PAGES[name]) name = 'list';
    S.tab = name;
    var tabs = document.querySelectorAll('#tabbar button[data-tab]');
    for (var i = 0; i < tabs.length; i++) {
      tabs[i].classList.toggle('on', tabs[i].getAttribute('data-tab') === name);
    }
    Object.keys(PAGES).forEach(function (k) {
      var el = $(PAGES[k]);
      if (el) el.hidden = (k !== name);
    });
    var isList = name === 'list';
    var sb = $('btnSearch');
    if (sb) sb.hidden = !isList;
    var chips = $('chips');
    if (chips) chips.hidden = !isList;
    if (!isList && !$('searchBox').hidden) toggleSearch();
    var sub = $('tbSub');
    if (sub) sub.textContent = TAB_SUB[name] || '';
    // 切页要回到顶部，否则上一页的长列表会把这个页的内容推出视口外
    window.scrollTo(0, 0);
    try { document.documentElement.scrollTop = 0; document.body.scrollTop = 0; } catch (e) { }
  }

  /** 点底部导航：先切页，再渲染该页内容 */
  function switchTab(name) {
    if (name === 'list' && S.selectMode) exitSelect();
    setTab(name);
    if (name === 'rec') renderRecPage();
    else if (name === 'dir') renderDirPage();
    else if (name === 'ai') renderAiPage();
    else if (name === 'stats') renderStatsPage();
    else if (name === 'more') renderMorePage();
  }

  function closeSheet() {
    $('detailWrap').hidden = true;
    // 从哪个页打开的详情，关掉就回哪个页（推荐页打开时不能跳回列表）
    if (S.tab === 'rec') renderRecPage();
  }

  /** 目录页：先渲染（候选目录显示"检测中"），拿到候选后只替换那一块 */
  function renderDirPage() {
    var seq = (renderDirPage._seq = (renderDirPage._seq || 0) + 1);
    $('pageDir').innerHTML = dirPageHTML(NATIVE ? null : []);
    if (!NATIVE) return;
    listRootsAsync().then(function (roots) {
      if (renderDirPage._seq !== seq || S.tab !== 'dir') return;
      $('pageDir').innerHTML = dirPageHTML(roots);
    });
  }

  function dirPageHTML(roots) {
    var st = F.statsOf(S.items);
    var scanned = S.scannedAt ? new Date(S.scannedAt) : null;

    var h = '<div class="page-hd"><h2>缓存目录</h2>' +
      '<p>' + (S.rootName ? esc(S.rootName) : '还没有扫描过目录') + '</p></div>';

    if (NATIVE) {
      var perm = false;
      try { perm = window.BiliNative.hasStorage(); } catch (e) { perm = false; }
      if (!perm) {
        h += '<div class="panel danger">' +
          '<div class="panel-hd"><span>还没拿到「所有文件访问」</span></div>' +
          '<p class="panel-note">没有这个权限，系统会把目录里的 entry.json、.m4s 全部过滤掉——' +
          '扫描时看起来像"空文件夹"，不是路径写错了。</p>' +
          '<div class="btn-row" style="margin-top:10px">' +
            '<button class="btn primary" data-act="grant">去开「所有文件访问」</button>' +
          '</div></div>';
      }
    }

    if (S.items.length) {
      h += '<div class="stat-card">' +
        statBox(st.count, '视频') +
        statBox(F.formatBytes(st.bytes), '占用') +
        statBox(st.groups, '分组') +
        statBox(st.incomplete, '未完成') +
      '</div>';
    }

    h += '<div class="panel">' +
      '<div class="panel-hd"><span>当前目录</span>' +
        '<span class="gc">' + (scanned ? (scanned.getMonth() + 1) + '/' + scanned.getDate() +
          ' ' + pad2(scanned.getHours()) + ':' + pad2(scanned.getMinutes()) + ' 扫描' : '未扫描') +
        '</span></div>' +
      '<div class="kv"><span>路径</span><b>' + esc(S.rootName || '—') + '</b></div>' +
      '<div class="kv"><span>条目</span><b>' + st.count + ' 个 · ' + F.formatBytes(st.bytes) + '</b></div>' +
      '<div class="btn-row" style="margin-top:10px">' +
        '<button class="btn primary" data-act="rescan">重新扫描</button>' +
        '<button class="btn ghost" data-act="path">手动填路径</button>' +
      '</div>' +
      '<p class="panel-note">扫描是增量的：B 站新下载的缓存，重扫一次就会出现在列表里。</p>' +
    '</div>';

    if (roots === null) {
      h += '<div class="panel"><div class="panel-hd"><span>检测到的目录</span>' +
        '<span class="gc">检测中…</span></div></div>';
    } else if (roots.length) {
      h += '<div class="panel"><div class="panel-hd"><span>检测到的目录</span>' +
        '<span class="gc">' + roots.length + ' 个</span></div><div class="row-list">';
      roots.forEach(function (r) {
        var name = r.path.split('/').pop() || r.path;
        var on = S.rootName && r.path === S.rootName;
        h += '<button class="row" data-root="' + esc(r.path) + '">' +
          '<svg><use href="#i-folder"/></svg>' +
          '<span class="row-t">' + esc(name) + (on ? '　· 当前' : '') +
          '<small>' + esc(r.path) + ' · ' + r.entries + ' 个视频</small></span>' +
          '<svg class="chev"><use href="#i-chevron"/></svg></button>';
      });
      h += '</div></div>';
    }

    h += '<div class="panel danger">' +
      '<div class="panel-hd"><span>清理缓存副本</span></div>' +
      '<p class="panel-note">删掉复制进来的那份文件夹（只删扫描目录本身），方便重新复制。' +
      '收藏 / 待看 / 标签 / 观看进度都保留。</p>' +
      '<div class="btn-row" style="margin-top:10px">' +
        '<button class="btn ghost" data-act="cleanup">清理缓存副本</button>' +
      '</div></div>';

    if (NATIVE) {
      var ci = null;
      try { ci = JSON.parse(window.BiliNative.cacheInfo()); } catch (e) { ci = null; }
      h += '<div class="panel">' +
        '<div class="panel-hd"><span>播放缓存</span>' +
          '<span class="gc">' + (ci && ci.count ? F.formatBytes(ci.bytes) : '空') + '</span></div>' +
        '<p class="panel-note">播放时生成的临时文件（' + esc((ci && ci.path) || '下载/.bcm-cache') + '）。</p>' +
        '<div class="btn-row" style="margin-top:10px">' +
          '<button class="btn ghost" data-act="cache">清空播放缓存</button>' +
        '</div></div>';
    }

    return h;
  }

  function pad2(n) { return n < 10 ? '0' + n : '' + n; }

  /* ---- 观看记录 ---- */

  var watchTimer = 0;

  function onWatch(id, ms, playInc) {
    var w = S.watch[id] || (S.watch[id] = { n: 0, ms: 0 });
    if (playInc) w.n = (w.n || 0) + 1;
    if (ms > 0) w.ms = (w.ms || 0) + ms;
    w.at = Date.now();

    // 每日聚合：统计页的「近 7 天」用
    var day = dayKey(Date.now());
    var d = S.daily[day] || (S.daily[day] = { ms: 0, n: 0 });
    if (playInc) d.n = (d.n || 0) + 1;
    if (ms > 0) d.ms = (d.ms || 0) + ms;
    pruneDaily();
    clearTimeout(watchTimer);
    watchTimer = setTimeout(function () {
      try { localStorage.setItem('bcm.watch', JSON.stringify(S.watch)); } catch (e) { /* ignore */ }
      saveDaily();
    }, 800);
  }

  /** 本地时区的 yyyy-mm-dd */
  function dayKey(ts) {
    var d = new Date(ts);
    return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2);
  }

  /** 只保留最近 730 天（月报/年报与上期对比要用），别让 localStorage 无限长 */
  function pruneDaily() {
    var keys = Object.keys(S.daily || {});
    if (keys.length <= 730) return;
    keys.sort();
    keys.slice(0, keys.length - 730).forEach(function (k) { delete S.daily[k]; });
  }

  function loadDaily() {
    try { S.daily = JSON.parse(localStorage.getItem('bcm.daily') || '{}') || {}; } catch (e) { S.daily = {}; }
  }

  function saveDaily() {
    try { localStorage.setItem('bcm.daily', JSON.stringify(S.daily)); } catch (e) { }
  }

  /** 一次观看结束（暂停/关闭）：记下来，统计页的「耐心」用 */
  function onSession(id, ms, count) {
    if (!ms || ms < 3000) return;
    S.sessions.push({ id: id || '', ms: Math.round(ms), v: count || 0, at: Date.now() });
    if (S.sessions.length > 200) S.sessions.splice(0, S.sessions.length - 200);
    try { localStorage.setItem('bcm.sessions', JSON.stringify(S.sessions)); } catch (e) { }
  }

  function loadSessions() {
    try { S.sessions = JSON.parse(localStorage.getItem('bcm.sessions') || '[]') || []; } catch (e) { S.sessions = []; }
  }

  /** 记住每个条目的轻量信息，缓存被删了统计也还能显示名字 */
  function saveMeta() {
    var out = {};
    Object.keys(S.meta).forEach(function (k) { out[k] = S.meta[k]; });
    try { localStorage.setItem('bcm.meta', JSON.stringify(out)); } catch (e) { }
  }

  function loadMeta() {
    try { S.meta = JSON.parse(localStorage.getItem('bcm.meta') || '{}') || {}; } catch (e) { S.meta = {}; }
  }

  function loadWatch() {
    try { S.watch = JSON.parse(localStorage.getItem('bcm.watch') || '{}') || {}; }
    catch (e) { S.watch = {}; }
  }

  function fmtMinutes(ms) {
    ms = Math.max(0, ms || 0);
    if (ms < 60000) return Math.round(ms / 1000) + ' 秒';   // 不足 1 分钟别显示 0 分钟
    var m = Math.round(ms / 60000);
    if (m < 60) return m + ' 分钟';
    return Math.floor(m / 60) + ' 小时 ' + (m % 60) + ' 分';
  }

  function statBox(v, label) {
    return '<div class="stat-box"><b>' + esc(String(v)) + '</b><span>' + esc(label) + '</span></div>';
  }

  /* 分组名口径与列表页一致：自定义名 > 合集名 > 单集缓存桶。
     之前直接用 it.title，导致统计页和列表页的分组名对不上。 */
  /**
   * 观看统计【以观看记录为准】，不看当前缓存列表。
   * 这样删掉缓存视频后，之前的观看数据不会跟着消失。
   */
  function collectStats() {
    var byGroup = {}, totalMs = 0, totalPlays = 0, items = [], deleted = 0;

    function metaOf(id) {
      var it = byId[id];
      if (it) return { title: it.title, sub: it.subTitle || '', group: it.groupTitle || '', live: true };
      var m = S.meta[id] || {};
      return { title: m.t || '', sub: m.s || '', group: m.g || '', live: false };
    }

    Object.keys(S.watch).forEach(function (id) {
      var w = S.watch[id];
      if (!w || (!w.ms && !w.n)) return;
      var info = metaOf(id);
      var mk = S.marks[id] || EMPTY;
      var title = info.title || '已删除的缓存';
      var sub = info.sub;
      // 合集内单集：标题就是集名（已删除的保留合集名，否则只剩「第 1 讲」看不出是什么）
      if (info.live && sub && info.group === title) { title = sub; sub = ''; }
      var g = mk.group || info.group || (info.live ? title : '已删除的缓存');
      if (!info.live) deleted++;

      totalMs += w.ms || 0;
      totalPlays += w.n || 0;
      var b = byGroup[g] || (byGroup[g] = { name: g, ms: 0, n: 0, v: 0 });
      b.ms += w.ms || 0;
      b.n += w.n || 0;
      b.v++;
      items.push({ id: id, title: title, sub: sub, g: g, ms: w.ms || 0, n: w.n || 0, live: info.live });
    });

    items.sort(function (a, b) { return b.ms - a.ms; });
    var groups = Object.keys(byGroup).map(function (k) { return byGroup[k]; })
      .sort(function (a, b) { return b.ms - a.ms; });
    return {
      byGroup: byGroup, groups: groups, items: items,
      totalMs: totalMs, totalPlays: totalPlays, deleted: deleted
    };
  }

  function buildStatsText() {
    var st = collectStats();
    var lines = [];
    lines.push('总观看时长：' + Math.round(st.totalMs / 60000) + ' 分钟；播放次数：' +
               st.totalPlays + '；看过的视频：' + st.items.length + ' 个');
    if (st.groups.length) {
      lines.push('按分组（时长降序）：');
      st.groups.slice(0, 12).forEach(function (g) {
        lines.push('  ' + g.name + '：' + Math.round(g.ms / 60000) + ' 分钟 / ' + g.v + ' 个视频 / ' + g.n + ' 次');
      });
    }
    if (st.items.length) {
      lines.push('看得最多的视频：');
      st.items.slice(0, 12).forEach(function (x) {
        lines.push('  ' + x.title + (x.sub ? ' / ' + x.sub : '') +
                  '（' + x.g + '）：' + Math.round(x.ms / 60000) + ' 分钟 / ' + x.n + ' 次');
      });
    }
    return lines.join('\n');
  }

  /* ================= AI 报告：周报 / 月报 / 年报 ================= */

  var REPORT_KIND = { week: '周报', month: '月报', year: '年报' };
  var reportStore = {};       // 文字版：key -> { text, at, kind, label, auto }
  var visualStore = {};       // 可视化版：key -> { data, at, kind, label, auto }
  var reportAuto = false;     // false = 手动，true = 自动生成
  var reportFmt = 'visual';   // 'visual' 可视化版（默认） / 'text' 文字版
  var storyAuto = true;       // 可视化报告是否自动翻页（bcm.storyAuto）
  var reportTab = 'week';
  var reportBusy = {};
  var reportErr = {};
  var visualBusy = {};
  var visualErr = {};

  function loadReports() {
    try {
      var o = JSON.parse(localStorage.getItem('bcm.reports') || '{}') || {};
      reportStore = (o.byKey && typeof o.byKey === 'object') ? o.byKey : {};
      visualStore = (o.visual && typeof o.visual === 'object') ? o.visual : {};
      reportAuto = !!o.auto;
      reportFmt = o.fmt === 'text' ? 'text' : 'visual';
      try { storyAuto = localStorage.getItem('bcm.storyAuto') !== '0'; } catch (e) { storyAuto = true; }
    } catch (e) { reportStore = {}; visualStore = {}; reportAuto = false; reportFmt = 'visual'; }
  }

  function saveReports() {
    try {
      localStorage.setItem('bcm.reports', JSON.stringify({
        auto: !!reportAuto, fmt: reportFmt, byKey: reportStore, visual: visualStore
      }));
    } catch (e) { /* ignore */ }
  }

  function pruneMap(store, limit) {
    var keys = Object.keys(store);
    if (keys.length <= limit) return;
    keys.sort(function (a, b) { return (store[a].at || 0) - (store[b].at || 0); });
    keys.slice(0, keys.length - limit).forEach(function (k) { delete store[k]; });
  }

  function pruneReports() { pruneMap(reportStore, 48); pruneMap(visualStore, 36); }

  function pad2(n) { return n < 10 ? '0' + n : '' + n; }

  /** 两个本地日期差几天（按日历日算，避开夏令时误差） */
  function calDayDiff(a, b) {
    var ua = Date.UTC(a.getFullYear(), a.getMonth(), a.getDate());
    var ub = Date.UTC(b.getFullYear(), b.getMonth(), b.getDate());
    return Math.round((ua - ub) / 86400000);
  }

  /** 本地周期：周（周一开始）/ 月 / 年 */
  function periodOf(kind, baseTs) {
    var now = baseTs ? new Date(baseTs) : new Date();
    var y = now.getFullYear(), m = now.getMonth(), d = now.getDate();
    var start, end, key, label;
    if (kind === 'month') {
      start = new Date(y, m, 1);
      end = new Date(y, m + 1, 0);
      key = 'month:' + y + '-' + pad2(m + 1);
      label = y + ' 年 ' + (m + 1) + ' 月';
    } else if (kind === 'year') {
      start = new Date(y, 0, 1);
      end = new Date(y, 11, 31);
      key = 'year:' + y;
      label = y + ' 年';
    } else {
      var wd = (now.getDay() + 6) % 7;         // 0 = 周一
      start = new Date(y, m, d - wd);
      end = new Date(y, m, d - wd + 6);
      // ISO 周编号：看本周周四落在哪一年
      var thu = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 3);
      var wy = thu.getFullYear();
      var week = Math.floor(calDayDiff(thu, new Date(wy, 0, 1)) / 7) + 1;
      key = 'week:' + wy + '-W' + pad2(week);
      label = wy + ' 年第 ' + week + ' 周';
    }
    start.setHours(0, 0, 0, 0);
    end.setHours(23, 59, 59, 999);
    return {
      kind: kind, key: key, label: label,
      range: (start.getMonth() + 1) + '/' + start.getDate() + ' – ' + (end.getMonth() + 1) + '/' + end.getDate(),
      start: start, end: end, startTs: start.getTime(), endTs: end.getTime()
    };
  }

  /** 某个周期内按日聚合的总时长（用于上期对比） */
  function periodMs(p) {
    var total = 0;
    var cur = new Date(p.start.getFullYear(), p.start.getMonth(), p.start.getDate());
    while (cur.getTime() <= p.end.getTime()) {
      total += ((S.daily || {})[dayKey(cur.getTime())] || {}).ms || 0;
      cur.setDate(cur.getDate() + 1);
    }
    return total;
  }

  /** 周/月/年统计：日聚合 + 会话明细 + 全量统计合并 */
  function periodStats(kind, baseTs) {
    var p = periodOf(kind, baseTs);
    var totalMs = 0, plays = 0, activeDays = 0, maxDay = null;
    var cur = new Date(p.start.getFullYear(), p.start.getMonth(), p.start.getDate());
    while (cur.getTime() <= p.end.getTime()) {
      var rec = (S.daily || {})[dayKey(cur.getTime())] || {};
      var ms = rec.ms || 0, n = rec.n || 0;
      totalMs += ms; plays += n;
      if (ms > 0) {
        activeDays++;
        if (!maxDay || ms > maxDay.ms) maxDay = { day: dayKey(cur.getTime()), ms: ms };
      }
      cur.setDate(cur.getDate() + 1);
    }
    var totalDays = calDayDiff(p.end, p.start) + 1;
    var now = new Date();
    var elapsedDays = p.endTs <= now.getTime()
      ? totalDays
      : Math.min(totalDays, Math.max(1, calDayDiff(now, p.start) + 1));

    // 周期内的连续观看会话（用于「看过什么」的明细；没有会话就退回累计）
    var sess = (S.sessions || []).filter(function (x) {
      return x && x.ms > 0 && x.at >= p.startTs && x.at <= p.endTs;
    });
    var msList = sess.map(function (x) { return x.ms; }).sort(function (a, b) { return a - b; });
    var avgSess = msList.length ? msList.reduce(function (a, b) { return a + b; }, 0) / msList.length : 0;
    var medianSess = msList.length ? msList[Math.floor(msList.length / 2)] : 0;
    var longestSess = msList.length ? msList[msList.length - 1] : 0;

    var st = collectStats();
    var info = {};
    st.items.forEach(function (it) { info[it.id] = it; });
    var idMs = {};
    sess.forEach(function (x) { if (x.id) idMs[x.id] = (idMs[x.id] || 0) + x.ms; });
    var topItems = Object.keys(idMs).map(function (id) {
      var it = info[id];
      var m = S.meta[id] || {};
      return {
        id: id, ms: idMs[id],
        title: it ? it.title : (m.t || '已删除的缓存'),
        sub: it ? it.sub : (m.s || ''),
        g: it ? it.g : (m.g || '')
      };
    }).sort(function (a, b) { return b.ms - a.ms; }).slice(0, 6);

    var byGroup = {};
    if (topItems.length) {
      Object.keys(idMs).forEach(function (id) {
        var it = info[id];
        var g = it ? it.g : ((S.meta[id] || {}).g || '未分组');
        byGroup[g] = (byGroup[g] || 0) + idMs[id];
      });
    } else {
      st.groups.forEach(function (g) { byGroup[g.name] = g.ms; });
    }
    var groups = Object.keys(byGroup).map(function (name) { return { name: name, ms: byGroup[name] }; })
      .sort(function (a, b) { return b.ms - a.ms; }).slice(0, 5);

    // 上期对比
    var prevBase = kind === 'year'
      ? new Date(p.start.getFullYear() - 1, 6, 1).getTime()
      : kind === 'month'
        ? new Date(p.start.getFullYear(), p.start.getMonth() - 1, 15).getTime()
        : p.startTs - 4 * 86400000;
    var prevMs = periodMs(periodOf(kind, prevBase));
    var deltaPct = prevMs > 0 ? Math.round((totalMs - prevMs) / prevMs * 100) : null;

    return {
      p: p, totalMs: totalMs, plays: plays, activeDays: activeDays,
      totalDays: totalDays, elapsedDays: elapsedDays,
      avgPerDayMs: elapsedDays ? totalMs / elapsedDays : 0,
      maxDay: maxDay,
      sessions: sess.length, avgSessMs: avgSess, medianSessMs: medianSess, longestSessMs: longestSess,
      prevMs: prevMs, deltaPct: deltaPct,
      topItems: topItems, groups: groups, allTime: st
    };
  }

  function fmtReportTime(ts) {
    var d = new Date(ts || Date.now());
    return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }

  function buildReportPrompt(kind, ps) {
    var name = REPORT_KIND[kind] || '报告';
    var p = ps.p;
    var L = [];
    L.push('你是一个观看习惯分析师。请根据下面的本地观看统计，写一份中文「' + name + '」。');
    L.push('周期：' + p.label + '（' + p.start.getFullYear() + '/' + (p.start.getMonth() + 1) + '/' + p.start.getDate() +
      ' – ' + p.end.getFullYear() + '/' + (p.end.getMonth() + 1) + '/' + p.end.getDate() + '）');
    L.push('');
    L.push('写作要求：');
    L.push('1. 直接给成品，不要寒暄，不要复述原始数据表，不要编造未给出的数字。');
    L.push('2. 分四段，每段用「【…】」起头：【一句话总结】【本期亮点】【变化与趋势】【下期建议】；建议要具体可执行。');
    L.push('3. 总字数 180~350 字；纯文本，段内可用「· 」列点，不要用 Markdown 表格或代码块。');
    L.push('4. 如果本期记录很少，如实说明并给轻量建议，不要硬编。');
    L.push('');
    L.push('【本地统计】');
    L.push('- 本期观看：' + fmtMinutes(ps.totalMs) + '，播放 ' + ps.plays + ' 次，活跃 ' +
      ps.activeDays + ' / ' + ps.totalDays + ' 天，日均 ' + fmtMinutes(ps.avgPerDayMs));
    if (ps.maxDay) L.push('- 单日最高：' + ps.maxDay.day + '（' + fmtMinutes(ps.maxDay.ms) + '）');
    L.push('- 较上期：' + (ps.deltaPct === null
      ? '上期无记录'
      : (ps.deltaPct > 0 ? '+' : '') + ps.deltaPct + '%（上期 ' + fmtMinutes(ps.prevMs) + '）'));
    if (ps.sessions) {
      L.push('- 单次观看：' + ps.sessions + ' 段，平均 ' + fmtDur(ps.avgSessMs) + '，最长 ' +
        fmtDur(ps.longestSessMs) + '，中位 ' + fmtDur(ps.medianSessMs));
    }
    if (ps.topItems.length) {
      L.push('- 本期看得最多的视频：');
      ps.topItems.forEach(function (x) {
        L.push('  · ' + x.title + (x.sub ? ' / ' + x.sub : '') + '（' + x.g + '）：' + fmtMinutes(x.ms));
      });
    }
    if (ps.groups.length) {
      L.push('- ' + (ps.topItems.length ? '本期分组分布' : '累计分组分布（参考）') + '：' +
        ps.groups.map(function (g) { return g.name + ' ' + fmtMinutes(g.ms); }).join('；'));
    }
    L.push('- 历史累计（仅供参考）：总时长 ' + fmtMinutes(ps.allTime.totalMs) + '，播放 ' +
      ps.allTime.totalPlays + ' 次，' + ps.allTime.items.length + ' 个视频，' + ps.allTime.groups.length + ' 个分组');
    return L.join('\n');
  }

  /* ---- 可视化报告：AI 文案 + 本地真实数据 ---- */

  function defaultVisualSummary(ps) {
    if (!ps.totalMs) return '这一期还没有观看记录，下一期再来看。';
    return '这一期累计看了 ' + fmtHours(ps.totalMs) + '，播放 ' + ps.plays + ' 次，在 ' + ps.activeDays + ' 天里打开过缓存。';
  }

  function buildVisualPrompt(kind, ps) {
    var name = REPORT_KIND[kind] || '报告';
    var p = ps.p;
    var L = [];
    L.push('你是年度/周期报告策划，请为一位用户设计一份可视化「' + name + '」的文案。');
    L.push('周期：' + p.label + '（' + p.start.getFullYear() + '/' + (p.start.getMonth() + 1) + '/' + p.start.getDate() +
      ' – ' + p.end.getFullYear() + '/' + (p.end.getMonth() + 1) + '/' + p.end.getDate() + '）');
    L.push('');
    L.push('要求：只写文案，界面会自己把数字做成大字号卡片，所以文案里尽量少堆数字、绝对不要编造数字；语气像年度报告，有画面感但不浮夸。');
    L.push('只输出一个 JSON 对象（不要 Markdown 代码块、不要解释），字段：');
    L.push('{');
    L.push('  "tag": "6~10 字的称号，贴合本期观看特征，有记忆点",');
    L.push('  "tagline": "12~24 字的一句话副标题",');
    L.push('  "summary": "一句话总结，28~50 字",');
    L.push('  "highlight": "亮点点评，28~50 字，可以引用下面给出的真实数字",');
    L.push('  "trend": "变化与趋势点评，28~50 字",');
    L.push('  "advice": ["下期建议 1，14~26 字", "下期建议 2，14~26 字"],');
    L.push('  "closing": "结尾寄语，18~34 字"');
    L.push('}');
    L.push('');
    L.push('【本地统计】');
    L.push('- 本期观看：' + fmtMinutes(ps.totalMs) + '，播放 ' + ps.plays + ' 次，活跃 ' +
      ps.activeDays + ' / ' + ps.totalDays + ' 天，日均 ' + fmtMinutes(ps.avgPerDayMs));
    if (ps.maxDay) L.push('- 单日最高：' + ps.maxDay.day + '（' + fmtMinutes(ps.maxDay.ms) + '）');
    L.push('- 较上期：' + (ps.deltaPct === null
      ? '上期无记录'
      : (ps.deltaPct > 0 ? '+' : '') + ps.deltaPct + '%（上期 ' + fmtMinutes(ps.prevMs) + '）'));
    if (ps.sessions) {
      L.push('- 单次观看：' + ps.sessions + ' 段，平均 ' + fmtDur(ps.avgSessMs) + '，最长 ' +
        fmtDur(ps.longestSessMs) + '，中位 ' + fmtDur(ps.medianSessMs));
    }
    if (ps.topItems.length) {
      L.push('- 本期看得最多：' + ps.topItems.slice(0, 5).map(function (x) {
        return x.title + (x.sub ? ' / ' + x.sub : '') + '（' + x.g + '，' + fmtMinutes(x.ms) + '）';
      }).join('；'));
    }
    if (ps.groups.length) {
      L.push('- ' + (ps.topItems.length ? '本期分组分布' : '累计分组分布（参考）') + '：' +
        ps.groups.map(function (g) { return g.name + ' ' + fmtMinutes(g.ms); }).join('；'));
    }
    L.push('- 历史累计（仅供参考）：总时长 ' + fmtMinutes(ps.allTime.totalMs) + '，播放 ' +
      ps.allTime.totalPlays + ' 次，' + ps.allTime.items.length + ' 个视频');
    return L.join('\n');
  }

  function normalizeVisual(o, ps) {
    function str(v, fb, max) {
      var s = (v == null ? '' : String(v)).replace(/\s+/g, ' ').trim();
      return (s || fb).slice(0, max || 120);
    }
    var adv = [];
    if (Array.isArray(o.advice)) {
      o.advice.forEach(function (x) {
        var s = (x == null ? '' : String(x)).replace(/\s+/g, ' ').trim();
        if (s && adv.length < 3) adv.push(s.slice(0, 60));
      });
    } else if (typeof o.advice === 'string' && o.advice.trim()) {
      adv.push(o.advice.replace(/\s+/g, ' ').trim().slice(0, 60));
    }
    if (!adv.length) adv.push('保持自己的节奏，下一期继续记下值得回看的内容。');
    return {
      tag: str(o.tag, '缓存旅人', 16),
      tagline: str(o.tagline, '这一期，把时间交给了喜欢的内容。', 36),
      summary: str(o.summary, defaultVisualSummary(ps), 100),
      highlight: str(o.highlight, '每一段观看都算数，节奏由你掌握。', 100),
      trend: str(o.trend, '和上期相比，你的观看节奏有了自己的形状。', 100),
      advice: adv,
      closing: str(o.closing, '下一期，继续记录。', 60)
    };
  }

  /** 大数字拆分：小时（1 位小数）/ 分钟 / 秒 */
  function bigDurParts(ms) {
    ms = Math.max(0, ms || 0);
    if (ms >= 3600000) {
      var h = ms / 3600000;
      if (h >= 10) return { n: Math.round(h), d: 0, u: '小时' };
      return { n: Math.round(h * 10) / 10, d: 1, u: '小时' };
    }
    if (ms >= 60000) return { n: Math.round(ms / 60000), d: 0, u: '分钟' };
    return { n: Math.round(ms / 1000), d: 0, u: '秒' };
  }

  function cntSpan(n, d, u, extra) {
    return '<b class="st-big' + (extra ? ' ' + extra : '') + '">' +
      '<span class="st-cnt" data-to="' + esc(String(n)) + '" data-dec="' + (d || 0) + '">' +
      esc(d ? Number(n).toFixed(d) : String(n)) + '</span><em>' + esc(u) + '</em></b>';
  }

  /** 把一句文案拆成逐字浮现的 span（--i 控制延迟） */
  function storyChars(text, cls) {
    var s = String(text || ''), out = '', n = 0;
    for (var i = 0; i < s.length; i++) {
      var ch = s.charAt(i);
      if (ch === ' ') { out += '<span class="st-sp"> </span>'; continue; }
      out += '<span class="st-ch' + (cls ? ' ' + cls : '') + '" style="--i:' + n + '">' + esc(ch) + '</span>';
      n++;
    }
    return out;
  }

  function storyRing(cls) {
    return '<div class="st-ring' + (cls ? ' ' + cls : '') + '" aria-hidden="true"><i></i><i></i><i></i></div>';
  }

  /** 漂浮粒子 + 呼吸光球（纯 CSS 动画；固定种子保证每次分布一致） */
  function storyFxHTML() {
    var seed = 20261226;
    function rnd() { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; }
    var h = '<div class="story-fx" aria-hidden="true">';
    for (var i = 0; i < 18; i++) {
      var x = (rnd() * 100).toFixed(1), y = (rnd() * 100).toFixed(1);
      var sz = (1.4 + rnd() * 3).toFixed(1), t = (9 + rnd() * 11).toFixed(1);
      var dl = (-rnd() * 16).toFixed(1), o = (0.12 + rnd() * 0.32).toFixed(2);
      h += '<i style="left:' + x + '%;top:' + y + '%;width:' + sz + 'px;height:' + sz + 'px;--t:' + t + 's;--dl:' + dl + 's;--o:' + o + '"></i>';
    }
    h += '<b class="fx-orb a"></b><b class="fx-orb b"></b></div>';
    return h;
  }

  /** 可视化报告的幻灯片：本地真实数据 + AI 文案（每页带自动翻页时长与分层动效） */
  function storySlides(kind, ps, v) {
    var p = ps.p;
    var slides = [];
    var seq = 0;
    function kick(t) { seq++; return '<div class="st-kicker">' + pad2(seq) + ' · ' + esc(t) + '</div>'; }
    var bp = bigDurParts(ps.totalMs);
    var deltaTxt = ps.deltaPct === null ? '上期无记录' : ((ps.deltaPct > 0 ? '+' : '') + ps.deltaPct + '%');

    // 1 封面：称号逐字砸下 + 旋转环
    slides.push({ cls: 'st-cover-slide', dur: 4200, html:
      '<div class="st-cover">' +
        storyRing('st-ring-cover') +
        '<div class="st-brand"><span class="st-mark">停云</span><span>' + esc(p.label) + '</span></div>' +
        '<div class="st-cover-mid">' +
          '<div class="st-kicker">' + esc(REPORT_KIND[kind] + ' · 可视化报告') + '</div>' +
          '<h2 class="st-tag">' + storyChars(v.tag, 'st-tag-ch') + '</h2>' +
          '<p class="st-tagline">' + esc(v.tagline) + '</p>' +
        '</div>' +
        '<div class="st-cover-foot">' +
          '<div class="st-cover-stat">' + cntSpan(bp.n, bp.d, bp.u) + '<span>本期累计观看</span></div>' +
          '<div class="st-hint">轻触继续 · 按住暂停 <i>→</i></div>' +
        '</div>' +
      '</div>' });

    // 2 时间账本
    var cmpMax = Math.max(ps.totalMs, ps.prevMs, 1);
    slides.push({ dur: 5200, html:
      kick('时间账本') +
      '<h3 class="st-h3">这一期，你看了多久</h3>' +
      '<div class="st-hero">' + cntSpan(bp.n, bp.d, bp.u) + '</div>' +
      '<div class="st-facts">' +
        '<div style="--i:0"><b>' + esc(fmtHours(ps.avgPerDayMs)) + '</b><span>日均</span></div>' +
        '<div style="--i:1"><b>' + ps.plays + '<em>次</em></b><span>播放</span></div>' +
        '<div style="--i:2"><b>' + esc(deltaTxt) + '</b><span>较上期</span></div>' +
      '</div>' +
      '<div class="st-cmp">' +
        '<div class="st-cmp-row"><span>上期</span><i><em style="width:' + (ps.prevMs ? Math.max(4, ps.prevMs / cmpMax * 100).toFixed(1) : 0) + '%"></em></i><b>' + esc(fmtHours(ps.prevMs)) + '</b></div>' +
        '<div class="st-cmp-row now"><span>本期</span><i><em style="width:' + (ps.totalMs ? Math.max(4, ps.totalMs / cmpMax * 100).toFixed(1) : 0) + '%"></em></i><b>' + esc(fmtHours(ps.totalMs)) + '</b></div>' +
      '</div>' });

    // 3 活跃节奏（热力格逐格点亮）
    var cells = [];
    var cur = new Date(p.start.getFullYear(), p.start.getMonth(), p.start.getDate());
    var mx = 1;
    while (cur.getTime() <= p.end.getTime()) {
      var rec = (S.daily || {})[dayKey(cur.getTime())] || {};
      var msd = rec.ms || 0;
      if (msd > mx) mx = msd;
      cells.push({ key: dayKey(cur.getTime()), m: cur.getMonth() + 1, d: cur.getDate(), ms: msd, wd: (cur.getDay() + 6) % 7 });
      cur.setDate(cur.getDate() + 1);
    }
    var gridCls = kind === 'week' ? 'g-week' : kind === 'month' ? 'g-month' : 'g-year';
    var offset = cells.length ? cells[0].wd : 0;
    var todayK = dayKey(Date.now());
    var step = kind === 'week' ? 75 : kind === 'month' ? 26 : 3;
    var grid = '<div class="st-heat ' + gridCls + '">';
    if (kind !== 'week') for (var bi = 0; bi < offset; bi++) grid += '<i class="st-blank"></i>';
    cells.forEach(function (x, ci) {
      var lv = x.ms <= 0 ? 0 : Math.min(4, Math.max(1, Math.ceil(x.ms / mx * 4)));
      var cls = 'lv' + lv + (ps.maxDay && x.key === ps.maxDay.day ? ' max' : '') + (x.key === todayK ? ' today' : '');
      grid += '<i class="' + cls + '" style="--d:' + Math.round(260 + ci * step) + 'ms" title="' + x.m + '/' + x.d + ' · ' + esc(fmtMinutes(x.ms)) + '"></i>';
    });
    grid += '</div>';
    var heatWk = kind === 'week'
      ? '<div class="st-heat-wk g-week"><span>一</span><span>二</span><span>三</span><span>四</span><span>五</span><span>六</span><span>日</span></div>'
      : '';
    slides.push({ dur: 6000, html:
      kick('活跃节奏') +
      '<h3 class="st-h3">在 <em>' + ps.activeDays + '</em> 天里打开了缓存</h3>' +
      '<p class="st-lead">共 ' + ps.totalDays + ' 天' +
        (ps.maxDay ? '，单日最高 ' + esc(ps.maxDay.day.slice(5).replace('-', '/')) + '（' + esc(fmtMinutes(ps.maxDay.ms)) + '）' : '') + '</p>' +
      heatWk + grid });

    // 4 看得最多（逐行飞入 + 进度条延迟生长）
    if (ps.topItems.length) {
      var topMax = ps.topItems[0].ms || 1;
      var list = ps.topItems.slice(0, 4).map(function (x, i) {
        return '<div class="st-rank-row" style="--i:' + i + '">' +
          '<span class="st-rank-no">' + pad2(i + 1) + '</span>' +
          '<span class="st-rank-main"><b>' + esc(x.title) + '</b>' +
            '<small>' + esc((x.sub ? x.sub + ' · ' : '') + (x.g || '未分组')) + '</small>' +
            '<i class="st-rank-bar"><em style="width:' + Math.max(4, x.ms / topMax * 100).toFixed(1) + '%"></em></i>' +
          '</span>' +
          '<span class="st-rank-val">' + esc(fmtMinutes(x.ms)) + '</span>' +
        '</div>';
      }).join('');
      slides.push({ dur: 5200, html:
        kick('看得最多') +
        '<h3 class="st-h3">反复打开的那几个</h3>' +
        '<div class="st-rank">' + list + '</div>' });
    }

    // 5 分组口味（百分比数字滚动）
    if (ps.groups.length) {
      var gSum = ps.groups.reduce(function (a, g) { return a + (g.ms || 0); }, 0) || 1;
      var gMax = ps.groups[0].ms || 1;
      var gRows = ps.groups.slice(0, 4).map(function (g, i) {
        var pct = Math.round(g.ms / gSum * 100);
        return '<div class="st-grp-row" style="--i:' + i + '">' +
          '<span class="st-grp-pct"><span class="st-cnt" data-to="' + pct + '" data-dec="0">' + pct + '</span><em>%</em></span>' +
          '<span class="st-grp-main"><b>' + esc(g.name) + '</b>' +
            '<i class="st-rank-bar"><em style="width:' + Math.max(4, g.ms / gMax * 100).toFixed(1) + '%"></em></i></span>' +
          '<span class="st-rank-val">' + esc(fmtMinutes(g.ms)) + '</span>' +
        '</div>';
      }).join('');
      slides.push({ dur: 5200, html:
        kick('口味坐标') +
        '<h3 class="st-h3">' + (ps.topItems.length ? '时间都花在了这些分组' : '累计分组回顾') + '</h3>' +
        '<div class="st-grps">' + gRows + '</div>' });
    }

    // 6 观看耐心
    if (ps.sessions) {
      var ap = bigDurParts(ps.avgSessMs);
      slides.push({ dur: 5000, html:
        kick('观看耐心') +
        '<h3 class="st-h3">平均每次坐下来看完一段</h3>' +
        '<div class="st-hero">' + cntSpan(ap.n, ap.d, ap.u) + '</div>' +
        '<div class="st-facts">' +
          '<div style="--i:0"><b>' + esc(fmtDur(ps.longestSessMs)) + '</b><span>最长一次</span></div>' +
          '<div style="--i:1"><b>' + esc(fmtDur(ps.medianSessMs)) + '</b><span>中位数</span></div>' +
          '<div style="--i:2"><b>' + ps.sessions + '<em>段</em></b><span>连续观看</span></div>' +
        '</div>' });
    }

    // 7 AI 点评（逐字浮现 + 分段滑入）
    var advHtml = v.advice.map(function (a) { return '<li>' + esc(a) + '</li>'; }).join('');
    slides.push({ cls: 'st-ai-slide', dur: 9000, html:
      '<div class="st-kicker">AI 点评</div>' +
      '<div class="st-quote-mark">“</div>' +
      '<p class="st-quote">' + storyChars(v.summary, 'st-quote-ch') + '</p>' +
      '<div class="st-ai-rows">' +
        '<div class="st-ai-row" style="--i:0"><span>亮点</span><p>' + esc(v.highlight) + '</p></div>' +
        '<div class="st-ai-row" style="--i:1"><span>趋势</span><p>' + esc(v.trend) + '</p></div>' +
        '<div class="st-ai-row" style="--i:2"><span>建议</span><ul>' + advHtml + '</ul></div>' +
      '</div>' });

    // 8 结尾
    slides.push({ cls: 'st-end-slide', dur: 0, html:
      '<div class="st-end">' +
        storyRing('st-ring-end') +
        '<div class="st-mark">停云</div>' +
        '<h3 class="st-end-title">' + storyChars(v.closing, 'st-end-ch') + '</h3>' +
        '<p class="st-end-meta">' + esc(p.label) + ' · ' + esc(p.range) + '</p>' +
        '<div class="st-end-btns">' +
          '<button class="st-btn primary" data-story="replay">再看一遍</button>' +
          '<button class="st-btn" data-story="copy">复制文案</button>' +
          '<button class="st-btn ghost" data-story="close">完成</button>' +
        '</div>' +
      '</div>' });

    return slides;
  }

  /* ---- 可视化报告全屏播放器（故事页 / 自动翻页 / 按住暂停 / 分层动效） ---- */

  var story = { open: false, kind: 'week', idx: 0, dir: 0, slides: [], data: null, key: '', touchAt: 0, pressAt: 0, holdTimer: 0, prevOverflow: '' };

  function openStory(kind) {
    kind = REPORT_KIND[kind] ? kind : 'week';
    var ps = periodStats(kind);
    var mem = visualStore[ps.p.key];
    if (!mem || !mem.data) { toast('还没有可视化报告，先生成一份'); return; }
    if (story.open) closeStory();
    story.open = true;
    story.kind = kind;
    story.idx = 0;
    story.dir = 0;
    story.key = ps.p.key;
    story.data = mem.data;
    story.pressAt = 0;
    story.slides = storySlides(kind, ps, mem.data);
    story.prevOverflow = document.body.style.overflow || '';
    var el = $('story'), stage = $('storyStage');
    if (!el || !stage) return;
    stage.innerHTML =
      storyFxHTML() +
      '<div class="story-top">' +
        '<div class="story-prog" id="storyProg">' +
          story.slides.map(function () { return '<i><em></em></i>'; }).join('') +
        '</div>' +
        '<button class="story-auto' + (storyAuto ? ' on' : '') + '" data-story="auto" type="button" aria-label="切换自动翻页">' + (storyAuto ? '自动' : '手动') + '</button>' +
        '<button class="story-x" data-story="close" aria-label="关闭报告">×</button>' +
      '</div>' +
      '<div class="story-body" id="storyBody"></div>' +
      '<div class="story-nav">' +
        '<button class="story-arrow" data-story="prev" aria-label="上一页">‹</button>' +
        '<span class="story-count" id="storyCount"></span>' +
        '<button class="story-arrow" data-story="next" aria-label="下一页">›</button>' +
      '</div>';
    el.hidden = false;
    el.classList.remove('paused');
    el.classList.toggle('auto-off', !storyAuto);
    el.style.setProperty('--px', '0');
    el.style.setProperty('--py', '0');
    el.setAttribute('aria-hidden', 'false');
    document.body.style.overflow = 'hidden';
    paintStory();
  }

  /** 同步自动 / 手动翻页 UI 与当前进度条动画 */
  function syncStoryAuto(restart) {
    var el = $('story');
    if (!el) return;
    el.classList.toggle('auto-off', !storyAuto);
    var btn = el.querySelector('[data-story="auto"]');
    if (btn) {
      btn.classList.toggle('on', storyAuto);
      btn.textContent = storyAuto ? '自动' : '手动';
    }
    var bar = el.querySelector('#storyProg i.on');
    var s = story.slides[story.idx] || {};
    if (bar) {
      var em = bar.querySelector('em');
      var manual = !storyAuto || !s.dur;
      bar.classList.toggle('manual', manual);
      if (em) {
        em.style.animationDuration = (s.dur || 0) + 'ms';
        if (restart && !manual) {
          em.style.animation = 'none';
          void em.offsetWidth;
          em.style.animation = '';
          em.style.animationDuration = (s.dur || 0) + 'ms';
        }
      }
    }
  }

  function toggleStoryAuto() {
    storyAuto = !storyAuto;
    try { localStorage.setItem('bcm.storyAuto', storyAuto ? '1' : '0'); } catch (e) { /* ignore */ }
    var el = $('story');
    if (el) el.classList.remove('paused');
    syncStoryAuto(true);
    toast(storyAuto ? '已开启自动翻页' : '已切换为手动翻页');
  }

  function closeStory() {
    if (!story.open) return;
    story.open = false;
    clearTimeout(story.holdTimer);
    var el = $('story'), stage = $('storyStage');
    if (el) {
      el.hidden = true;
      el.classList.remove('paused');
      el.setAttribute('aria-hidden', 'true');
    }
    if (stage) stage.innerHTML = '';
    document.body.style.overflow = story.prevOverflow || '';
    story.prevOverflow = '';
  }

  function paintStory() {
    if (!story.open) return;
    var s = story.slides[story.idx] || story.slides[0];
    var body = $('storyBody');
    if (!body || !s) return;
    var dirCls = story.dir > 0 ? ' dir-next' : story.dir < 0 ? ' dir-prev' : ' dir-init';
    // 旧页留一层做模糊退场，避免硬切
    var old = body.querySelector('.st-slide');
    if (old) {
      old.className = 'st-leaving' + dirCls;
      old.setAttribute('aria-hidden', 'true');
      (function (dead) {
        setTimeout(function () { if (dead.parentNode) dead.parentNode.removeChild(dead); }, 440);
      })(old);
    }
    body.insertAdjacentHTML('beforeend',
      '<section class="st-slide' + (s.cls ? ' ' + s.cls : '') + dirCls + '" data-i="' + story.idx + '">' + s.html + '</section>');
    body.scrollTop = 0;

    var prog = $('storyProg');
    if (prog) {
      for (var i = 0; i < prog.children.length; i++) {
        var bar = prog.children[i];
        var em = bar.querySelector('em');
        if (i < story.idx) bar.className = 'done';
        else if (i === story.idx) {
          bar.className = 'on' + ((!storyAuto || !s.dur) ? ' manual' : '');
          if (em) em.style.animationDuration = (s.dur || 0) + 'ms';
        } else bar.className = '';
      }
    }
    var count = $('storyCount');
    if (count) count.textContent = (story.idx + 1) + ' / ' + story.slides.length;
    var prev = document.querySelector('#storyStage [data-story="prev"]');
    var next = document.querySelector('#storyStage [data-story="next"]');
    if (prev) prev.disabled = story.idx <= 0;
    if (next) next.disabled = story.idx >= story.slides.length - 1;
    animateStoryNums(body);
  }

  function storyMove(delta) {
    if (!story.open) return;
    var n = story.idx + delta;
    if (n < 0 || n >= story.slides.length) return;
    story.dir = delta > 0 ? 1 : -1;
    story.idx = n;
    paintStory();
  }

  function animateStoryNums(root) {
    var reduce = false;
    try { reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { /* ignore */ }
    var els = root ? root.querySelectorAll('.st-cnt') : [];
    for (var i = 0; i < els.length; i++) {
      (function (el) {
        var to = parseFloat(el.getAttribute('data-to')) || 0;
        var dec = parseInt(el.getAttribute('data-dec') || '0', 10) || 0;
        if (reduce || to <= 0 || !window.requestAnimationFrame) {
          el.textContent = dec ? to.toFixed(dec) : String(Math.round(to));
          return;
        }
        var t0 = 0, dur = 1100;
        el.textContent = dec ? (0).toFixed(dec) : '0';
        function step(ts) {
          if (!t0) t0 = ts;
          var k = Math.min(1, (ts - t0) / dur);
          var e = k >= 1 ? 1 : 1 - Math.pow(2, -10 * k);
          el.textContent = dec ? (to * e).toFixed(dec) : String(Math.round(to * e));
          if (k < 1 && el.isConnected) requestAnimationFrame(step);
          else el.textContent = dec ? to.toFixed(dec) : String(Math.round(to));
        }
        requestAnimationFrame(step);
      })(els[i]);
    }
  }

  function storyText(kind, ps, v) {
    var lines = [];
    lines.push(ps.p.label + ' · ' + REPORT_KIND[kind]);
    lines.push('称号：' + v.tag + ' —— ' + v.tagline);
    lines.push('本期时长 ' + fmtHours(ps.totalMs) + ' ｜ 播放 ' + ps.plays + ' 次 ｜ 活跃 ' + ps.activeDays + '/' + ps.totalDays + ' 天' +
      (ps.deltaPct === null ? '' : ' ｜ 较上期 ' + (ps.deltaPct > 0 ? '+' : '') + ps.deltaPct + '%'));
    if (ps.maxDay) lines.push('单日最高：' + ps.maxDay.day + '（' + fmtMinutes(ps.maxDay.ms) + '）');
    if (ps.topItems.length) {
      lines.push('看得最多：' + ps.topItems.slice(0, 3).map(function (x) { return x.title + '（' + fmtMinutes(x.ms) + '）'; }).join('、'));
    }
    lines.push('');
    lines.push('总结：' + v.summary);
    lines.push('亮点：' + v.highlight);
    lines.push('趋势：' + v.trend);
    lines.push('建议：');
    v.advice.forEach(function (a) { lines.push('· ' + a); });
    lines.push(v.closing);
    lines.push('—— 停云 · ' + ps.p.label);
    return lines.join('\n');
  }

  function copyStoryText(btn) {
    if (!story.data) return;
    var txt = storyText(story.kind, periodStats(story.kind), story.data);
    var done = function () {
      if (btn) {
        btn.textContent = '已复制';
        setTimeout(function () { if (btn) btn.textContent = '复制文案'; }, 1600);
      }
      toast('已复制报告文案');
    };
    var fail = function () { toast('复制失败，可长按文字手动选择'); };
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(txt).then(done).catch(fail);
      } else fail();
    } catch (e) { fail(); }
  }

  function bindStory() {
    var el = $('story');
    if (!el) return;
    el.addEventListener('click', function (e) {
      var actEl = e.target.closest('[data-story]');
      if (actEl) {
        var a = actEl.getAttribute('data-story');
        if (a === 'close') closeStory();
        else if (a === 'prev') storyMove(-1);
        else if (a === 'next') storyMove(1);
        else if (a === 'replay') {
          story.dir = 0; story.idx = 0;
          el.classList.remove('paused');
          paintStory();
        }
        else if (a === 'copy') copyStoryText(actEl);
        else if (a === 'auto') toggleStoryAuto();
        return;
      }
      if (e.target.closest('.story-top') || e.target.closest('.story-nav')) return;
      if (Date.now() - story.touchAt < 400) return;
      // 点画面左侧 1/4 回上一页，其余翻下一页（QQ 音乐年度报告式）
      var r = el.getBoundingClientRect();
      var x = e.clientX - r.left;
      if (x < r.width * 0.24) storyMove(-1); else storyMove(1);
    });

    // 自动翻页：当前进度条走完 → 下一页
    el.addEventListener('animationend', function (e) {
      var t = e.target;
      if (!t || t.tagName !== 'EM' || e.animationName !== 'stProgFill') return;
      if (!story.open || !storyAuto || el.classList.contains('paused')) return;
      var bar = t.parentNode;
      if (!bar || !bar.parentNode || bar.parentNode.id !== 'storyProg') return;
      storyMove(1);
    });

    // 按住暂停自动翻页（轻触仍翻页）
    function pressStart(e) {
      if (!story.open || (e.target && e.target.closest('button'))) return;
      if (e.type === 'mousedown' && e.button !== 0) return;
      story.pressAt = Date.now();
      clearTimeout(story.holdTimer);
      story.holdTimer = setTimeout(function () {
        if (story.open) el.classList.add('paused');
      }, 170);
    }
    function pressEnd() {
      clearTimeout(story.holdTimer);
      el.classList.remove('paused');
      if (story.pressAt && Date.now() - story.pressAt > 380) story.touchAt = Date.now();
      story.pressAt = 0;
    }
    el.addEventListener('mousedown', pressStart);
    el.addEventListener('mouseup', pressEnd);
    el.addEventListener('mouseleave', pressEnd);
    el.addEventListener('touchstart', pressStart, { passive: true });
    el.addEventListener('touchend', pressEnd, { passive: true });
    el.addEventListener('touchcancel', pressEnd, { passive: true });

    // 鼠标移动时的轻微视差：粒子/光球跟着偏移
    el.addEventListener('pointermove', function (e) {
      if (e.pointerType === 'touch' || !story.open) return;
      var r = el.getBoundingClientRect();
      var px = (e.clientX - r.left) / Math.max(1, r.width) - 0.5;
      var py = (e.clientY - r.top) / Math.max(1, r.height) - 0.5;
      el.style.setProperty('--px', (px * 16).toFixed(1));
      el.style.setProperty('--py', (py * 16).toFixed(1));
    });
    el.addEventListener('pointerleave', function () {
      el.style.setProperty('--px', '0');
      el.style.setProperty('--py', '0');
    });

    var tx = 0, ty = 0, tracking = false;
    el.addEventListener('touchstart', function (e) {
      if (e.touches.length !== 1 || e.target.closest('button')) { tracking = false; return; }
      tracking = true; tx = e.touches[0].clientX; ty = e.touches[0].clientY;
    }, { passive: true });
    el.addEventListener('touchend', function (e) {
      if (!tracking || !e.changedTouches.length) return;
      tracking = false;
      var dx = e.changedTouches[0].clientX - tx, dy = e.changedTouches[0].clientY - ty;
      if (Math.abs(dx) > 46 && Math.abs(dx) > Math.abs(dy) * 1.3) {
        story.touchAt = Date.now();
        storyMove(dx < 0 ? 1 : -1);
      }
    }, { passive: true });
    document.addEventListener('keydown', function (e) {
      if (!story.open) return;
      if (e.key === 'Escape') { closeStory(); return; }
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown' || e.key === ' ' || e.key === 'PageDown') {
        e.preventDefault(); storyMove(1); return;
      }
      if (e.key === 'ArrowLeft' || e.key === 'ArrowUp' || e.key === 'PageUp') {
        e.preventDefault(); storyMove(-1);
      }
    });
  }

  /** 文字版报告正文区（HTML 片段） */
  function textBodyHTML(name, key, busy, err, hasAi) {
    var mem = reportStore[key];
    var h = '';
    if (busy) {
      h += '<div class="report-body report-wait"><div class="spinner"></div><p>AI 正在根据' + name + '数据写报告…</p></div>';
    } else if (mem && mem.text) {
      h += '<div class="report-body report-text">' + esc(mem.text) + '</div>';
      if (err) h += '<p class="report-err-line">重新生成失败：' + esc(err) + '</p>';
      h += '<div class="report-foot"><span>' + esc(fmtReportTime(mem.at)) + ' 生成 · ' + (mem.auto ? '自动' : '手动') + '</span>' +
        (hasAi
          ? '<button class="btn tiny plain" data-act="reportgen">重新生成</button>'
          : '<button class="btn tiny plain" data-act="aireportcfg">去配置</button>') +
        '</div>';
    } else if (!hasAi) {
      h += '<div class="report-body report-empty"><p>还没有配置 AI 接口和 Key。配置后就能根据上面的统计生成' + name + '。</p>' +
        '<button class="btn tiny primary" data-act="aireportcfg">去配置 AI</button></div>';
    } else if (err) {
      h += '<div class="report-body report-empty report-err"><p>生成失败：' + esc(err) + '</p>' +
        '<button class="btn tiny primary" data-act="reportgen">重试</button></div>';
    } else {
      h += '<div class="report-body report-empty"><p>还没有' + name + '。点下面按钮，让 AI 根据本期统计写一份。</p>' +
        '<button class="btn tiny primary" data-act="reportgen">生成' + name + '</button></div>';
    }
    return h;
  }

  /** 可视化版报告预览区（HTML 片段） */
  function visualBodyHTML(kind, name, ps, busy, err, hasAi) {
    var key = ps.p.key;
    var mem = visualStore[key];
    var h = '';
    if (busy) {
      h += '<div class="report-body report-wait"><div class="spinner"></div><p>AI 正在设计可视化' + name + '…</p></div>';
    } else if (mem && mem.data) {
      var v = mem.data;
      var pages = storySlides(kind, ps, v).length;
      h += '<div class="report-body story-prev">' +
        '<span class="story-prev-tag">' + esc(v.tag) + '</span>' +
        '<p class="story-prev-line">' + esc(v.tagline) + '</p>' +
        '<p class="story-prev-sum">' + esc(v.summary) + '</p>' +
        '<div class="story-prev-strip"><i></i><i></i><i></i><i></i><i></i><span>' + name + ' · ' + pages + ' 页可翻页卡片</span></div>' +
      '</div>';
      if (err) h += '<p class="report-err-line">重新生成失败：' + esc(err) + '</p>';
      h += '<div class="report-foot"><span>' + esc(fmtReportTime(mem.at)) + ' 生成 · ' + (mem.auto ? '自动' : '手动') + '</span>' +
        '<span class="report-foot-btns">' +
          (hasAi
            ? '<button class="btn tiny plain" data-act="reportvgen">重新生成</button>'
            : '<button class="btn tiny plain" data-act="aireportcfg">去配置</button>') +
          '<button class="btn tiny primary" data-act="storyopen">播放报告</button>' +
        '</span></div>';
    } else if (!hasAi) {
      h += '<div class="report-body report-empty"><p>还没有配置 AI 接口和 Key。配置后就能把上面的统计生成可翻页的可视化' + name + '。</p>' +
        '<button class="btn tiny primary" data-act="aireportcfg">去配置 AI</button></div>';
    } else if (err) {
      h += '<div class="report-body report-empty report-err"><p>生成失败：' + esc(err) + '</p>' +
        '<button class="btn tiny primary" data-act="reportvgen">重试</button></div>';
    } else {
      h += '<div class="report-body report-empty"><p>还没有可视化' + name + '。点下面按钮，让 AI 把本期统计设计成可翻页的报告。</p>' +
        '<button class="btn tiny primary" data-act="reportvgen">生成可视化' + name + '</button></div>';
    }
    return h;
  }

  function reportPanelHTML() {
    var kind = REPORT_KIND[reportTab] ? reportTab : 'week';
    var ps = periodStats(kind);
    var key = ps.p.key;
    var isVisual = reportFmt !== 'text';
    var busy = isVisual ? !!visualBusy[key] : !!reportBusy[key];
    var err = isVisual ? (visualErr[key] || '') : (reportErr[key] || '');
    var cfg = loadAiCfg();
    var hasAi = !!(cfg.url && cfg.key && cfg.model);
    var empty = !(ps.totalMs > 0 || ps.plays > 0);
    var name = REPORT_KIND[kind];
    var deltaTxt = ps.deltaPct === null ? '—' : ((ps.deltaPct > 0 ? '+' : '') + ps.deltaPct + '%');

    var h = '<div class="panel report-panel" id="reportPanel">';
    h += '<div class="panel-hd"><span>AI 报告</span>' +
      '<span class="report-hd-sub">' + (isVisual ? '可视化生成' : '文字总结') + '</span></div>';

    h += '<div class="report-tabs" role="tablist" aria-label="报告周期">';
    ['week', 'month', 'year'].forEach(function (k) {
      h += '<button class="rtab' + (k === kind ? ' on' : '') + '" role="tab" aria-selected="' + (k === kind) +
        '" data-report-tab="' + k + '">' + REPORT_KIND[k] + '</button>';
    });
    h += '</div>';

    // 文字版 / 可视化版 自选 + 自动生成开关
    h += '<div class="report-tools">' +
      '<div class="report-fmt" role="tablist" aria-label="报告形态">' +
        '<button class="rftab' + (!isVisual ? ' on' : '') + '" role="tab" aria-selected="' + (!isVisual) + '" data-report-fmt="text">文字版</button>' +
        '<button class="rftab' + (isVisual ? ' on' : '') + '" role="tab" aria-selected="' + isVisual + '" data-report-fmt="visual">可视化版</button>' +
      '</div>' +
      '<label class="switch" title="自动生成：进入统计页或切换周期时自动生成当期报告">' +
      '<input type="checkbox" id="reportAuto"' + (reportAuto ? ' checked' : '') + ' aria-label="自动生成报告"><i></i>' +
      '<em>' + (reportAuto ? '自动' : '手动') + '</em></label>' +
    '</div>';

    h += '<div class="report-period"><b>' + esc(ps.p.label) + '</b><span>' + esc(ps.p.range) + '</span></div>';

    // 本期统计摘要与报告放在同一块里
    h += '<div class="report-facts">' +
      '<div><b>' + esc(fmtHours(ps.totalMs)) + '</b><span>本期时长</span></div>' +
      '<div><b>' + esc(String(ps.plays)) + '</b><span>播放次数</span></div>' +
      '<div><b>' + esc(String(ps.activeDays)) + '</b><span>活跃天数</span></div>' +
      '<div><b>' + esc(deltaTxt) + '</b><span>较上期</span></div>' +
    '</div>';

    if (empty) {
      h += '<div class="report-body report-empty"><p>这个周期还没有观看记录，先去看几个视频，再回来生成' + name + '。</p></div>';
    } else if (isVisual) {
      h += visualBodyHTML(kind, name, ps, busy, err, hasAi);
    } else {
      h += textBodyHTML(name, key, busy, err, hasAi);
    }

    h += '<p class="panel-note report-note">' +
      (reportAuto
        ? '自动已开启：进入统计页或切到某个周期时，若当期还没有报告会自动生成；已有报告不会重复调用。'
        : '手动模式：点「生成」才会调用 AI。打开右上角开关后，进入统计页会自动生成当期报告。') +
      '报告只保存在本机。</p>';
    h += '</div>';
    return h;
  }

  function paintReportPanel() {
    var box = $('reportPanel');
    if (box) box.outerHTML = reportPanelHTML();
  }

  function selectReportTab(kind) {
    if (!REPORT_KIND[kind]) return;
    reportTab = kind;
    if (S.tab === 'stats') paintReportPanel();
    maybeAutoReport();
  }

  /** 切换文字版 / 可视化版（记住选择） */
  function selectReportFmt(fmt) {
    if (fmt !== 'text' && fmt !== 'visual') return;
    if (reportFmt === fmt) return;
    reportFmt = fmt;
    saveReports();
    if (S.tab === 'stats') paintReportPanel();
    maybeAutoReport();
  }

  function generateReport(kind, force) {
    if (!REPORT_KIND[kind]) return;
    var ps = periodStats(kind);
    var key = ps.p.key;
    if (reportBusy[key]) return;
    if (!force && reportStore[key] && reportStore[key].text) return;
    if (!(ps.totalMs > 0 || ps.plays > 0)) {
      if (force) toast('这个周期还没有观看记录');
      return;
    }
    var cfg = loadAiCfg();
    if (!(cfg.url && cfg.key && cfg.model)) {
      if (force) { toast('先配置 AI 接口和 Key'); if (S.tab === 'stats') paintReportPanel(); }
      return;
    }
    reportTab = kind;
    reportBusy[key] = true;
    reportErr[key] = '';
    if (S.tab === 'stats') paintReportPanel();
    aiChat(buildReportPrompt(kind, ps)).then(function (txt) {
      reportBusy[key] = false;
      if (!txt) {
        reportErr[key] = '模型没有返回内容';
      } else {
        reportStore[key] = { text: txt, at: Date.now(), kind: kind, label: ps.p.label, auto: !force };
        pruneReports();
        saveReports();
      }
      if (S.tab === 'stats') paintReportPanel();
    }).catch(function (e) {
      reportBusy[key] = false;
      reportErr[key] = String((e && e.message) || e || '请求失败');
      if (S.tab === 'stats') paintReportPanel();
    });
  }

  /** 可视化版：AI 出文案 JSON + 本地真实数据拼成翻页卡片 */
  function generateVisual(kind, force, openAfter) {
    if (!REPORT_KIND[kind]) return;
    var ps = periodStats(kind);
    var key = ps.p.key;
    if (visualBusy[key]) return;
    if (!force && visualStore[key] && visualStore[key].data) return;
    if (!(ps.totalMs > 0 || ps.plays > 0)) {
      if (force) toast('这个周期还没有观看记录');
      return;
    }
    var cfg = loadAiCfg();
    if (!(cfg.url && cfg.key && cfg.model)) {
      if (force) { toast('先配置 AI 接口和 Key'); if (S.tab === 'stats') paintReportPanel(); }
      return;
    }
    reportTab = kind;
    visualBusy[key] = true;
    visualErr[key] = '';
    if (S.tab === 'stats') paintReportPanel();
    aiChat(buildVisualPrompt(kind, ps)).then(function (txt) {
      visualBusy[key] = false;
      var obj = extractJson(txt);
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
        visualErr[key] = 'AI 返回的内容不是有效 JSON';
      } else {
        visualStore[key] = { data: normalizeVisual(obj, ps), at: Date.now(), kind: kind, label: ps.p.label, auto: !force };
        pruneReports();
        saveReports();
      }
      var okData = visualStore[key] && visualStore[key].data && !visualErr[key];
      if (openAfter && okData) openStory(kind);
      if (S.tab === 'stats') paintReportPanel();
    }).catch(function (e) {
      visualBusy[key] = false;
      visualErr[key] = String((e && e.message) || e || '请求失败');
      if (S.tab === 'stats') paintReportPanel();
    });
  }

  /** 自动模式：进统计页 / 切周期时，当前形态的当期报告还没生成才请求一次；失败后等手动重试 */
  function maybeAutoReport() {
    if (!reportAuto || S.tab !== 'stats') return;
    var kind = REPORT_KIND[reportTab] ? reportTab : 'week';
    var ps = periodStats(kind);
    var key = ps.p.key;
    if (!(ps.totalMs > 0 || ps.plays > 0)) return;
    var cfg = loadAiCfg();
    if (!(cfg.url && cfg.key && cfg.model)) return;
    if (reportFmt === 'text') {
      if (reportBusy[key] || reportErr[key]) return;
      if (reportStore[key] && reportStore[key].text) return;
      generateReport(kind, false);
    } else {
      if (visualBusy[key] || visualErr[key]) return;
      if (visualStore[key] && visualStore[key].data) return;
      generateVisual(kind, false);
    }
  }

  function renderStatsPage() {
    var st = collectStats();
    var h = '<div class="page-hd"><h2>观看统计</h2>' +
      '<p>只记本机播放，不上传。计时按实际播放秒数累计。</p></div>';

    // 日聚合单独统计：即使旧版没有 watch 记录，只要这几天有数据也要显示趋势
    var weekMsAll = 0;
    Object.keys(S.daily || {}).forEach(function (k) {
      weekMsAll += (S.daily[k] && S.daily[k].ms) || 0;
    });

    // 只有日聚合、没有旧 watch 记录时，用日聚合兜底顶部总数，避免出现「0 分钟」配着有柱状图
    if (!st.totalMs && weekMsAll) {
      st.totalMs = weekMsAll;
      st.totalPlays = Object.keys(S.daily || {}).reduce(function (a, k) {
        return a + ((S.daily[k] && S.daily[k].n) || 0);
      }, 0);
    }

    if (!st.totalMs && !st.totalPlays && !weekMsAll) {
      h += '<div class="panel"><p class="panel-note">还没有观看记录，播几个视频再回来看。</p></div>';
    } else {
      h += '<div class="stat-card">' +
        statBox(fmtMinutes(st.totalMs), '总时长') +
        statBox(st.totalPlays, '播放次数') +
        statBox(st.items.length, '看过的视频') +
        statBox(st.groups.length, '涉及分组') +
      '</div>';

      // AI 周报 / 月报 / 年报：和上面的统计摘要合并在一块
      h += reportPanelHTML();

      // 近 7 天趋势
      var days = [];
      var weekTotal = 0;
      for (var di = 6; di >= 0; di--) {
        var ts = Date.now() - di * 86400000;
        var k = dayKey(ts);
        var msD = (S.daily[k] || {}).ms || 0;
        weekTotal += msD;
        var dt = new Date(ts);
        days.push({
          label: (dt.getMonth() + 1) + '/' + dt.getDate(),
          ms: msD,
          today: di === 0
        });
      }
      var maxD = 1;
      days.forEach(function (d) { if (d.ms > maxD) maxD = d.ms; });
      h += '<div class="panel"><div class="panel-hd"><span>近 7 天</span>' +
        '<span class="panel-sub">共 ' + fmtMinutes(weekTotal) + '</span></div>' +
        '<div class="daily">' +
        days.map(function (d) {
          var hgt = d.ms > 0 ? Math.max(4, Math.round((d.ms / maxD) * 100)) : 2;
          return '<div class="dcol' + (d.today ? ' today' : '') + '" title="' + d.label + ' · ' + fmtMinutes(d.ms) + '">' +
            '<i style="height:' + hgt + '%"></i>' +
            '<span>' + d.label + '</span></div>';
        }).join('') +
        '</div></div>';

      // 耐心指标：平均每次看多久（用会话记录，没有就退回 总时长/次数）
      var sess = (S.sessions || []).filter(function (x) { return x && x.ms > 0; });
      var avgMs = sess.length
        ? sess.reduce(function (a, x) { return a + x.ms; }, 0) / sess.length
        : (st.totalPlays ? st.totalMs / st.totalPlays : 0);
      var longest = sess.length ? Math.max.apply(null, sess.map(function (x) { return x.ms; })) : 0;
      var sorted = sess.map(function (x) { return x.ms; }).sort(function (a, b) { return a - b; });
      var median = sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;
      var sampleN = sess.length || st.totalPlays;

      if (avgMs > 0) {
        h += '<div class="panel patience">' +
          '<div class="panel-hd"><span>耐心指标</span>' +
            '<span class="panel-sub">' + sampleN + ' 段连续观看</span></div>' +
          '<div class="patience-big">' + fmtDur(avgMs) + '<em>平均每段</em></div>' +
          '<div class="patience-facts">' +
            '<div><b>' + (longest ? fmtDur(longest) : '—') + '</b><span>最长一次</span></div>' +
            '<div><b>' + (median ? fmtDur(median) : '—') + '</b><span>中位数</span></div>' +
            '<div><b>' + fmtDur(st.totalMs) + '</b><span>累计时长</span></div>' +
          '</div>' +
          '<p class="panel-note">按「连续观看」计：自动连播、切集、3 分钟内的暂停都算同一段；' +
            '暂停超过 3 分钟或退出播放器才切段。</p>' +
        '</div>';
      }

      if (sess.length) {
        h += '<div class="panel"><div class="panel-hd"><span>最近连续观看</span>' +
          '<span class="panel-sub">每段时长</span></div><div class="row-list">';
        sess.slice(-5).reverse().forEach(function (x) {
          var it = byId[x.id], m = S.meta[x.id] || {};
          var t = it ? (it.subTitle && it.groupTitle === it.title ? it.subTitle : it.title)
                     : (m.s || m.t || '已删除的缓存');
          var d = new Date(x.at);
          var when = (d.getMonth() + 1) + '/' + d.getDate() + ' ' +
                     ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
          h += '<div class="row static"><svg><use href="#i-clock"/></svg>' +
            '<span class="row-t">' + esc(t) +
            '<small>' + when + (it ? '' : ' · 缓存已删除') + '</small>' +
            '<small>' + fmtDur(x.ms) +
            (x.v > 1 ? ' · 跨 ' + x.v + ' 个视频' : '') + '</small></span></div>';
        });
        h += '</div></div>';
      }

      if (st.groups.length) {
        var maxG = st.groups[0].ms || 1;
        h += '<div class="panel"><div class="panel-hd"><span>分组排行</span></div><div class="bars">';
        st.groups.slice(0, 8).forEach(function (g) {
          h += '<div class="bar-row">' +
            '<span class="bl">' + esc(g.name) + '</span>' +
            '<span class="bv"><i style="width:' + Math.max(3, (g.ms / maxG) * 100).toFixed(1) + '%"></i></span>' +
            '<span class="bn">' + fmtMinutes(g.ms) + '</span></div>';
        });
        h += '</div></div>';
      }

      if (st.items.length) {
        h += '<div class="panel"><div class="panel-hd"><span>看得最多</span></div><div class="row-list">';
        st.items.slice(0, 8).forEach(function (x) {
          h += '<div class="row static"><svg><use href="#i-play"/></svg>' +
            '<span class="row-t">' + esc(x.title) +
            (x.sub ? '<small>' + esc(x.sub) + '</small>' : '') +
            '<small>' + fmtMinutes(x.ms) + ' · ' + x.n + ' 次' +
            (x.live ? '' : ' · 缓存已删除') + '</small></span></div>';
        });
        h += '</div></div>';
      }
    }

    if (st.totalMs || st.totalPlays) {
      h += '<div class="panel">' +
        '<div class="panel-hd"><span>AI 分析</span></div>' +
        '<p class="panel-note">把上面的统计摘要发给模型，让它说说你在看什么、有没有偏科。</p>' +
        '<div class="btn-row" style="margin-top:10px">' +
          '<button class="btn primary" data-act="aistats">让 AI 分析一下</button></div>' +
        '<pre class="report" id="aiStatsOut" hidden></pre>' +
      '</div>';
    }

    $('pageStats').innerHTML = h;
    window.__statsSummary = buildStatsText();
    maybeAutoReport();
  }

  /** 通用对话（复用已保存的 AI 配置） */
  function aiChat(prompt) {
    var cfg = loadAiCfg();
    if (!cfg.url || !cfg.key || !cfg.model) {
      return Promise.reject(new Error('还没配置 AI 接口和 Key'));
    }
    var body = JSON.stringify({
      model: cfg.model,
      temperature: 0.4,
      messages: [{ role: 'user', content: prompt }]
    });
    return httpRequestAsync('POST', normBase(cfg.url) + '/chat/completions',
                            { Authorization: 'Bearer ' + cfg.key }, body).then(function (res) {
      if (res.status !== 200) {
        var e = new Error('HTTP ' + res.status);
        e.raw = String(res.body || '').slice(0, 300);
        throw e;
      }
      var d = JSON.parse(res.body);
      var msg = d.choices && d.choices[0] && d.choices[0].message;
      var c = msg && msg.content;
      if (c instanceof Array) c = c.map(function (x) { return (x && (x.text || '')) || ''; }).join('');
      if ((!c || !String(c).trim()) && msg && msg.reasoning_content) c = msg.reasoning_content;
      return String(c || '').trim();
    });
  }

  function aiAnalyzeStats() {
    var out = $('aiStatsOut');
    var cfg = loadAiCfg();
    if (!cfg.key) {
      toast('先配置 AI 接口');
      switchTab('ai');
      return;
    }
    if (out) { out.hidden = false; out.textContent = '正在分析…'; }
    var prompt = '你是一个观看习惯分析师。下面是一个人的本地视频观看统计。\n' +
      '请用中文给出 4-6 句分析：主要在看什么、时间集中在哪几类、有没有明显偏科，' +
      '最后给 2 条具体可执行的建议。不要罗列原始数据，直接给结论，语气自然。\n\n' +
      (window.__statsSummary || '（暂无数据）');
    aiChat(prompt).then(function (txt) {
      if (out) out.textContent = txt || '（模型没有返回内容）';
    }).catch(function (e) {
      if (out) {
        out.textContent = '分析失败：' + String((e && e.message) || e) +
          (e && e.raw ? '\n' + e.raw : '');
      }
    });
  }

  /* ================= 菜单 ================= */

  function renderMorePage() {
    var theme = loadPrefs().theme || 'auto';
    var themeLabel = theme === 'auto' ? '跟随系统' : theme === 'dark' ? '深色' : '浅色';
    var ci = null;
    if (NATIVE) { try { ci = JSON.parse(window.BiliNative.cacheInfo()); } catch (e) { ci = null; } }
    var cacheSub = (ci && ci.count)
      ? (F.formatBytes(ci.bytes) + ' · ' + ci.count + ' 个文件')
      : '暂无';

    var h = '<div class="page-hd"><h2>更多</h2><p>导出、外观、诊断与说明</p></div>';

    var vis = filtered();
    var scope = vis.length === S.items.length
      ? ('全部 ' + S.items.length + ' 条')
      : ('当前筛选 ' + vis.length + ' / ' + S.items.length + ' 条');

    h += '<div class="panel"><div class="panel-hd"><span>导出</span>' +
      '<span class="gc">' + esc(scope) + '</span></div><div class="row-list">' +
      row('export-csv', 'i-download', '导出清单 CSV', 'Excel 可直接打开，带观看统计') +
      row('export-json', 'i-download', '导出 JSON', '含标记、分组与观看进度') +
      row('import-json', 'i-upload', '导入 JSON 备份', '恢复标记 / 分组 / 进度') +
    '</div></div>';

    h += '<div class="panel"><div class="panel-hd"><span>设置</span></div><div class="row-list">' +
      row('theme', 'i-moon', '外观', themeLabel) +
      (NATIVE ? row('cache', 'i-trash', '清空播放缓存', cacheSub) : '') +
      (!NATIVE ? row('pick', 'i-folder', '重新选择缓存目录', S.rootName || '未选择') : '') +
      (!NATIVE && S.hasHandle ? row('resume', 'i-refresh', '继续上次目录', '免重新选择') : '') +
      (deferredPrompt ? row('install', 'i-download', '安装到桌面', '离线可用') : '') +
      row('diagnose', 'i-info', '扫描诊断', '找不到缓存时看这里') +
      row('decode', 'i-info', '本机解码能力', '看 AV1 是不是在软解') +
      row('clear', 'i-trash', '清空所有标记与进度', '不会删除缓存文件', true) +
    '</div></div>';

    h += '<div class="panel"><div class="panel-hd"><span>关于</span></div>' +
      '<div class="kv"><span>版本</span><b>' + esc((NATIVE && window.BiliNative.version) ? window.BiliNative.version() : '4.4.0') + '</b></div>' +
      '<p class="panel-note">完全离线：解析、播放都在本机完成，不上传任何文件。' +
      'AI 只在你填了接口后联网，且只发送标题。</p>' +
      '<div class="btn-row" style="margin-top:10px">' +
        '<button class="btn ghost" data-act="about">使用说明</button></div>' +
    '</div>';

    $('pageMore').innerHTML = h;
  }

  /** 页面里的动作分发（目录 / AI / 统计） */
  function onPageClick(e) {
    var rb = e.target.closest('[data-root]');
    if (rb) { nativeScan(rb.getAttribute('data-root')); return; }

    var rtab = e.target.closest('[data-report-tab]');
    if (rtab) { selectReportTab(rtab.getAttribute('data-report-tab')); return; }

    var rfmt = e.target.closest('[data-report-fmt]');
    if (rfmt) { selectReportFmt(rfmt.getAttribute('data-report-fmt')); return; }

    var btn = e.target.closest('[data-act]');
    if (!btn) return;
    var act = btn.getAttribute('data-act');

    if (act === 'reportgen') { generateReport(reportTab, true); return; }
    if (act === 'reportvgen') { generateVisual(reportTab, true, false); return; }
    if (act === 'storyopen') { openStory(reportTab); return; }
    if (act === 'aireportcfg') { switchTab('ai'); return; }
    if (act === 'aigrade') { aiGrade(); return; }
    if (act === 'useinstr') {
      S.aiAsk = S.aiSuggested || '';
      var ta = $('aiAsk');
      if (ta) ta.value = S.aiAsk;
      toast('已填进指令，点「开始整理」执行');
      return;
    }
    if (act === 'aicancel') {
      if (S.aiRunning) { S.aiAbort = true; toast('正在取消…', true); }
      return;
    }
    if (act === 'rescan' || act === 'path' || act === 'cleanup' || act === 'cache') {
      return onMenuClick(e);
    }
    return onDetailClick(e);
  }

  function row(act, icon, title, sub, danger) {
    return '<button class="row' + (danger ? ' danger' : '') + '" data-act="' + act + '">' +
      '<span class="row-ic"><svg><use href="#' + icon + '"/></svg></span>' +
      '<span class="row-t">' + esc(title) + (sub ? '<small>' + esc(sub) + '</small>' : '') + '</span>' +
      '<svg class="chev"><use href="#i-chevron"/></svg>' +
    '</button>';
  }

  function onMenuClick(e) {
    var btn = e.target.closest('[data-act]');
    if (!btn) return;
    var act = btn.dataset.act;

    if (act === 'pick') return pickFolder();
    if (act === 'resume') return resumeHandle();
    if (act === 'export-csv') {
      if (!S.items.length) return toast('还没有数据');
      var list = filtered();
      if (!list.length) return toast('当前筛选没有内容');
      var narrowed = list.length !== S.items.length;
      return exportCSV(list, narrowed ? '筛选结果' : '全部');
    }
    if (act === 'import-json') { importJSON(); return; }
    if (act === 'export-json') {
      if (!S.items.length) return toast('还没有数据');
      var list2 = filtered();
      if (!list2.length) return toast('当前筛选没有内容');
      return exportJSON(list2);
    }
    if (act === 'theme') {
      var t = loadPrefs().theme || 'auto';
      var next = t === 'auto' ? 'light' : t === 'light' ? 'dark' : 'auto';
      applyTheme(next);
      savePrefs({ theme: next });
      toast('外观：' + (next === 'auto' ? '跟随系统' : next === 'light' ? '浅色' : '深色'));
      return;
    }
    if (act === 'install') {
      if (!deferredPrompt) return;
      deferredPrompt.prompt();
      deferredPrompt.userChoice.then(function () { deferredPrompt = null; });
      return;
    }
    if (act === 'clear') {
      if (!confirm('清空所有收藏 / 待看 / 标签 / 自定义分组 / 观看进度 / 观看统计？\n' +
                   '缓存文件不会被删除。此操作不可恢复。')) return;
      Promise.all([g.DB.clear('marks'), g.DB.clear('progress')]).then(function () {
        S.marks = Object.create(null);
        S.progress = Object.create(null);
        S.watch = Object.create(null);
        S.daily = {};
        S.sessions = [];
        reportStore = {}; reportErr = {}; reportBusy = {};
        visualStore = {}; visualErr = {}; visualBusy = {};
        try {
          localStorage.removeItem('bcm.watch');
          localStorage.removeItem('bcm.daily');
          localStorage.removeItem('bcm.sessions');
          saveReports();
        } catch (e) { /* ignore */ }
        render();
        if (S.tab === 'stats') renderStatsPage();
        else if (S.tab === 'ai') renderAiPage();
        toast('已清空标记与观看统计');
      });
      return;
    }
    if (act === 'rescan') return nativeScan(null, false);
    if (act === 'path') { window.BiliNative.promptRoot(); return; }
    if (act === 'cleanup') {
      if (!NATIVE) return toast('网页版请在文件管理器里删');
      if (S.demo) return toast('演示数据不能清理');
      var root = S.rootName;
      if (!root) return toast('还没有扫描过目录');
      var st0 = F.statsOf(S.items);
      var msg = '将删除这个文件夹及其全部内容：\n\n' + root + '\n\n' +
                '已识别 ' + st0.count + ' 个视频 · ' + F.formatBytes(st0.bytes) + '\n\n' +
                '· 收藏 / 待看 / 标签 / 观看进度会保留\n' +
                '· 删完需要重新从 B 站缓存复制一份进来\n' +
                '· 不可恢复\n\n确定删除？';
      if (!confirm(msg)) return;

      // 递归删几千文件要好几秒，走后台任务并给出进度
      var btn = document.querySelector('#pageDir [data-act="cleanup"]');
      if (btn) btn.disabled = true;

      // 实时计时：删除大目录可能要几分钟，只显示"正在删除…"会让人以为卡死
      var t0 = Date.now();
      toast('正在删除… 0s', true);
      var tick = setInterval(function () {
        toast('正在删除… ' + Math.round((Date.now() - t0) / 1000) + 's', true);
      }, 1000);

      nativeJob(function () { return window.BiliNative.deleteTree(root); }, null, 1800000, 'delete',
                window.BiliNative.deleteTreeDirect
                  ? function () { return window.BiliNative.deleteTreeDirect(root); } : null)
        .then(function (r) {
          clearInterval(tick);
          if (btn) btn.disabled = false;
          if (!r || !r.ok) {
            var why = r && r.reason;
            toast(why === 'protected' ? '已拒绝：这个路径受保护，不能删'
              : ('删除失败' + (why ? '：' + why : '')));
            return;
          }
          S.items = [];
          S.files = Object.create(null);
          S.progress = S.progress || {};
          S.rootName = '';
          S.scannedAt = 0;
          byId = Object.create(null);
          g.DB.del('kv', 'items');
          render();
          if (S.tab === 'dir') renderDirPage();
          toast('已删除 ' + (r.files || 0) + ' 个文件，释放 ' + F.formatBytes(r.bytes || 0));
        })
        .catch(function (e) {
          clearInterval(tick);
          if (btn) btn.disabled = false;
          var msg = String((e && e.message) || e);
          toast(msg === 'timeout'
            ? '删除超时：目录可能太大，建议先在文件管理器里删掉大部分再试'
            : ('删除失败：' + msg.slice(0, 40)));
        });
      return;
    }
    if (act === 'cache') {
      var ci2 = null;
      try { ci2 = JSON.parse(window.BiliNative.cacheInfo()); } catch (e) { }
      if (!ci2 || !ci2.count) return toast('没有可清理的播放缓存');
      if (!confirm('清空 ' + F.formatBytes(ci2.bytes) + ' 的播放缓存？\n只删应用自己产生的临时文件，不动你的缓存和标记。')) return;
      if (window.BiliNative.clearCacheJob) {
        toast('正在清理播放缓存…', true);
        nativeJob(function () { return window.BiliNative.clearCacheJob(); }, null, 120000)
          .then(function (r) {
            toast(r && r.ok
              ? ('已清空 ' + r.files + ' 个临时文件，释放 ' + F.formatBytes(r.bytes || 0))
              : '清理失败，稍后再试');
            if (S.tab === 'dir') renderDirPage();
          })
          .catch(function () { toast('清理失败：任务超时'); });
      } else {
        window.BiliNative.clearCache();
        toast('已清空 ' + F.formatBytes(ci2.bytes));
      }
      return;
    }
    if (act === 'ai') { switchTab('ai'); return; }
    if (act === 'diagnose') {
      if (!NATIVE) return toast('网页版没有扫描诊断');
      return showScanReport(null, null);
    }
    if (act === 'decode') return runDecodeProbe();
    if (act === 'about') {
      alert(
        '停云 · 离线片库\n\n' +
        '· 完全离线：所有解析、播放都在本机完成，不上传任何文件\n' +
        '· 支持 B 站缓存目录 entry.json 解析，自动识别番剧 / 分P / 清晰度\n' +
        '· 自带播放器：video.m4s + audio.m4s 双流同步播放，支持本地弹幕与续播\n\n' +
        '缓存目录：Android/data/tv.danmaku.bili/download\n' +
        'Android 11 起需先把 download 文件夹复制到可访问的位置（如 Download/bili）再导入。'
      );
    }
  }

  /* ================= 偏好 & 主题 ================= */

  function loadPrefs() {
    try {
      return JSON.parse(localStorage.getItem('bcm.prefs') || '{}') || {};
    } catch (e) { return {}; }
  }

  function savePrefs(patch) {
    var p = loadPrefs();
    p.groupBy = S.groupBy;
    p.sort = S.sort;
    p.collapsed = S.collapsed;
    p = Object.assign(p, patch || {});
    try { localStorage.setItem('bcm.prefs', JSON.stringify(p)); } catch (e) { /* ignore */ }
  }

  function applyTheme(t) {
    document.documentElement.dataset.theme = t || 'auto';
    var dark = t === 'dark' ||
      (t !== 'light' && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
    var meta = document.querySelector('meta[name="theme-color"]');
    // 界面固定为纯黑白深色，状态栏也统一成同一个底色
    if (meta) meta.setAttribute('content', '#0a0b0c');
  }

  function restorePrefs() {
    var p = loadPrefs();
    if (p.groupBy) S.groupBy = p.groupBy;
    if (p.sort) S.sort = p.sort;
    if (p.collapsed) S.collapsed = p.collapsed;
  }

  /* ================= 原生壳回调 ================= */

  window.__nativeBack = function () {
    if (player && player.isOpen && player.isOpen()) { player.close(); return true; }
    if (story.open) { closeStory(); return true; }
    if (!$('timerWrap').hidden) { closeTimerSheet(); return true; }
    if (!$('detailWrap').hidden) { $('detailWrap').hidden = true; return true; }
    if (S.tab && S.tab !== 'list') { switchTab('list'); return true; }
    if (S.selectMode) { exitSelect(); return true; }
    if (!$('searchBox').hidden) { toggleSearch(); return true; }
    return false;
  };

  window.__onNativeRoot = function (path) {
    if (path) nativeScan(path);
  };

  window.__onNativeStorage = function () {
    var p = S.pendingRoot || '';
    S.pendingRoot = '';
    S.permAsked = false;
    toast('权限已开启，正在重扫…');
    nativeScan(p || null);
  };

  /* ================= 启动 ================= */

  restorePrefs();
  loadWatch();
  loadReports();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})(window);
