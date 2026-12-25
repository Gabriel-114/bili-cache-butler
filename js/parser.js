/*!
 * BiliCache Parser — B 站缓存目录解析核心（纯逻辑，无 DOM 依赖）
 * 浏览器：window.BiliParser ；Node：module.exports
 */
(function (global, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else global.BiliParser = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /* ================= 清晰度 ================= */

  var QUALITY_LABEL = {
    127: '8K', 126: '杜比视界', 125: 'HDR', 120: '4K', 116: '1080P60',
    112: '1080P+', 80: '1080P', 74: '720P60', 64: '720P',
    32: '480P', 16: '360P', 6: '240P', 5: '144P'
  };
  var QUALITY_RANK = {
    127: 127, 126: 126, 125: 125, 120: 120, 116: 116, 112: 112,
    80: 80, 74: 74, 64: 64, 32: 32, 16: 16, 6: 6, 5: 5
  };

  function qualityLabel(q) {
    q = Number(q) || 0;
    if (!q) return '未知清晰度';
    return QUALITY_LABEL[q] || (q + 'P');
  }
  function qualityRank(q) {
    q = Number(q) || 0;
    return QUALITY_RANK[q] || q;
  }

  /* ================= 格式化 ================= */

  function formatBytes(b) {
    b = Number(b) || 0;
    if (b <= 0) return '0 B';
    var units = ['B', 'KB', 'MB', 'GB', 'TB'];
    var i = 0, n = b;
    while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
    var s = (i === 0 || n >= 100) ? Math.round(n) : n.toFixed(1);
    return s + ' ' + units[i];
  }

  function formatDuration(ms) {
    var total = Math.round((Number(ms) || 0) / 1000);
    if (total <= 0) return '--:--';
    var h = Math.floor(total / 3600);
    var m = Math.floor((total % 3600) / 60);
    var s = total % 60;
    var pad = function (v) { return v < 10 ? '0' + v : '' + v; };
    return h > 0 ? h + ':' + pad(m) + ':' + pad(s) : m + ':' + pad(s);
  }

  function formatDate(ms) {
    var d = new Date(Number(ms) || 0);
    if (!(d.getTime() > 0)) return '';
    var pad = function (v) { return v < 10 ? '0' + v : '' + v; };
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  function formatRelative(ms, now) {
    var t = Number(ms) || 0;
    if (!(t > 0)) return '';
    now = Number(now) || Date.now();
    var diff = now - t, day = 86400000;
    if (diff < 0) return '刚刚';
    if (diff < 3600000) return Math.max(1, Math.round(diff / 60000)) + ' 分钟前';
    if (diff < day) return Math.round(diff / 3600000) + ' 小时前';
    if (diff < day * 2) return '昨天';
    if (diff < day * 30) return Math.round(diff / day) + ' 天前';
    if (diff < day * 365) return Math.round(diff / (day * 30)) + ' 个月前';
    return formatDate(t);
  }

  /* ================= 路径 ================= */

  function normPath(p) {
    return String(p || '').replace(/\\/g, '/').replace(/\/+/g, '/').replace(/^\.\//, '');
  }
  function basename(p) {
    p = normPath(p);
    var i = p.lastIndexOf('/');
    return i < 0 ? p : p.slice(i + 1);
  }
  function dirname(p) {
    p = normPath(p);
    var i = p.lastIndexOf('/');
    return i <= 0 ? '' : p.slice(0, i);
  }

  /** 去掉 download 之前的前缀，得到与「选中哪个目录」无关的稳定相对路径 */
  function stableRel(p) {
    var parts = normPath(p).split('/').filter(Boolean);
    for (var i = parts.length - 1; i >= 0; i--) {
      if (parts[i].toLowerCase() === 'download') return parts.slice(i + 1).join('/');
    }
    return parts.join('/');
  }

  function hash32(str) {
    var h = 5381;
    str = String(str);
    for (var i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) & 0x7fffffff;
    return h.toString(36);
  }

  /* ================= 文件分类 ================= */

  function classify(name) {
    var n = String(name || '').toLowerCase();
    if (n === 'entry.json' || n === 'entry.json.bak') return 'entry';
    if (n === 'index.json') return 'index';
    if (n.indexOf('danmaku') === 0) return 'danmaku';
    if (/^video\.(m4s|mp4|blv|flv|ts)$/.test(n)) return 'video';
    if (/^audio\.(m4s|mp4|blv|flv|ts)$/.test(n)) return 'audio';
    if (n === '0.blv' || n === '0.m4s') return 'video';
    if (/\.(m4s|blv)$/.test(n)) return 'media';
    if (/\.(mp4|flv|mkv|webm|ts)$/.test(n)) return 'media';
    if (/\.(jpg|jpeg|png|webp)$/.test(n)) return 'image';
    return 'other';
  }

  /* ================= entry.json ================= */

  function tryParseJson(text) {
    if (!text) return null;
    var s = String(text).replace(/^\uFEFF/, '').trim();
    try { return JSON.parse(s); } catch (e) { /* 尾部可能有脏数据 */ }
    var end = s.lastIndexOf('}');
    if (end > 0) {
      try { return JSON.parse(s.slice(0, end + 1)); } catch (e2) { /* ignore */ }
    }
    return null;
  }

  function num(v, dft) {
    var n = Number(v);
    return isFinite(n) ? n : (dft === undefined ? 0 : dft);
  }

  function pickMedia(files) {
    var medias = [];
    for (var i = 0; i < files.length; i++) {
      var f = files[i];
      var k = f.cls || classify(f.name || basename(f.path));
      if (k === 'video' || k === 'audio' || k === 'media') medias.push(f);
    }
    function byName(n) {
      for (var i = 0; i < medias.length; i++) {
        if (basename(medias[i].path).toLowerCase() === n) return medias[i];
      }
      return null;
    }
    // 按前缀匹配（video.* / audio.*），兼容 m4s、mp4、webm 等不同封装
    function byPrefix(pre) {
      var order = { m4s: 0, mp4: 1, ts: 2, blv: 3, flv: 4, webm: 5 };
      var cands = medias.filter(function (f) {
        return basename(f.path).toLowerCase().indexOf(pre + '.') === 0;
      });
      cands.sort(function (a, b) {
        var ea = basename(a.path).split('.').pop().toLowerCase();
        var eb = basename(b.path).split('.').pop().toLowerCase();
        return (order[ea] === undefined ? 9 : order[ea]) - (order[eb] === undefined ? 9 : order[eb]);
      });
      return cands[0] || null;
    }
    var video = byPrefix('video') || byName('0.blv') || byName('0.m4s');
    var audio = byPrefix('audio');
    var rest = medias.filter(function (f) { return f !== video && f !== audio; });
    rest.sort(function (a, b) { return (b.size || 0) - (a.size || 0); });
    if (!video && rest.length) video = rest.shift();
    return { video: video, audio: audio, merged: !audio && !!video, others: rest };
  }

  function pickExtras(files) {
    var danmaku = null, cover = null;
    for (var i = 0; i < files.length; i++) {
      var f = files[i];
      var k = f.cls || classify(f.name || basename(f.path));
      if (k === 'danmaku' && !danmaku) danmaku = f;
      else if (k === 'image' && !cover) cover = f;
    }
    return { danmaku: danmaku, cover: cover };
  }

  /**
   * 解析单个章节目录
   * @param {string} text  entry.json 文本
   * @param {string} dir   章节目录
   * @param {Array}  files 归属该目录的文件 [{path,name,size,file,cls}]
   * @returns {Object|null} item
   */
  function parseEntry(text, dir, files) {
    var e = tryParseJson(text);
    if (!e || typeof e !== 'object') return null;

    var pd = (e.page_data && typeof e.page_data === 'object') ? e.page_data : null;
    var ep = (e.ep && typeof e.ep === 'object') ? e.ep : null;

    var title = String(e.title || (pd && pd.download_title) || (ep && ep.index_title) || '').trim();
    if (!title) title = basename(dir) || '未命名视频';

    var isEp = !!ep && (ep.index_title != null || ep.episode_index != null);
    var page = num(pd && pd.page, 0) || num(ep && ep.episode_index, 0) || 1;

    var subTitle = '';
    if (isEp) {
      subTitle = String(ep.index_title || '').trim();
      if (!subTitle && ep.episode_index != null) subTitle = '第 ' + ep.episode_index + ' 话';
    } else if (pd) {
      var part = String(pd.part || '').trim();
      var dlSub = String(pd.download_subtitle || '').trim();
      var alias = part || dlSub;
      if (alias && alias !== title && !(page === 1 && alias === dlSub)) subTitle = alias;
      if (!subTitle && dlSub && dlSub !== title) subTitle = dlSub;
    }

    var media = pickMedia(files);
    var extras = pickExtras(files);

    var bytes = 0, danmakuBytes = 0, coverBytes = 0;
    if (media.video) bytes += num(media.video.size, 0);
    if (media.audio) bytes += num(media.audio.size, 0);
    for (var i = 0; i < media.others.length; i++) bytes += num(media.others[i].size, 0);
    if (extras.danmaku) danmakuBytes = num(extras.danmaku.size, 0);
    if (extras.cover) coverBytes = num(extras.cover.size, 0);

    var declared = num(e.total_bytes, 0);
    var complete = e.is_completed !== false;
    if (!media.video) complete = false;
    else if (declared > 0 && bytes > 0 && bytes / declared < 0.95) complete = false;

    var quality = num(e.prefered_video_quality, 0) || num(e.quality, 0) || num(e.type_tag, 0);
    var duration = num(e.total_time_milli, 0) || num(e.total_time_ms, 0) || num(e.duration, 0);

    var avid = num(e.av_id, 0) || num(e.avid, 0) || num(ep && ep.av_id, 0);
    var cid = num(e.cid, 0) || num(pd && pd.cid, 0) || num(ep && ep.cid, 0);
    var bvid = String(e.bvid || '').trim();
    var seasonId = num(e.season_id, 0) || num(ep && ep.season_id, 0);

    var rel = stableRel(dir);
    var id;
    if (bvid && cid) id = 'b:' + bvid + ':' + cid;
    else if (avid && cid) id = 'a:' + avid + ':' + cid;
    else id = 'p:' + hash32(rel);

    var groupKey;
    if (seasonId > 0) groupKey = 'season:' + seasonId;
    else if (avid > 0) groupKey = 'av:' + avid;
    else groupKey = 'dir:' + hash32(stableRel(dirname(dir)));

    var addedAt = num(e.create_time, 0) || num(e.last_modified, 0) || num(e.add_time, 0);

    return {
      id: id,
      title: title,
      subTitle: subTitle,
      isEp: isEp,
      page: page,
      orderIndex: isEp ? (num(ep.episode_index, page) || page) : page,
      owner: String(e.owner_name || '').trim(),
      ownerId: num(e.owner_id, 0),
      cover: String(e.cover || (ep && ep.cover) || '').trim(),
      quality: quality,
      qualityLabel: qualityLabel(quality),
      duration: duration,
      bytes: bytes,
      danmakuBytes: danmakuBytes,
      coverBytes: coverBytes,
      declaredBytes: declared,
      complete: complete,
      addedAt: addedAt,
      bvid: bvid,
      avid: avid,
      cid: cid,
      seasonId: seasonId,
      danmakuCount: num(e.danmaku_count, 0),
      mediaType: num(e.media_type, 0),
      isCharge: !!e.is_charge_video,
      groupKey: groupKey,
      groupTitle: '',
      groupKind: seasonId > 0 ? 'season' : 'video',
      path: rel,
      absPath: normPath(dir),
      hasVideo: !!media.video,
      hasAudio: !!media.audio,
      hasDanmaku: !!extras.danmaku,
      hasLocalCover: !!extras.cover,
      merged: media.merged
    };
  }

  /* ================= 扫描：把文件按 entry 归组 ================= */

  function normalizeFiles(rawFiles) {
    var out = [];
    for (var i = 0; i < rawFiles.length; i++) {
      var raw = rawFiles[i];
      var p = normPath(raw.path || raw.webkitRelativePath || raw.name || '');
      if (!p) continue;
      var name = raw.name || basename(p);
      out.push({
        path: p,
        name: name,
        size: num(raw.size, 0),
        file: raw.file || raw,
        cls: classify(name)
      });
    }
    return out;
  }

  /**
   * @param {Array} rawFiles [{path,name,size,file}]
   * @returns {{buckets:Array, all:Array, orphan:Array}}
   */
  function groupFilesByEntry(rawFiles) {
    var all = normalizeFiles(rawFiles);
    var buckets = [];
    var byDir = Object.create(null);
    var i, f;

    for (i = 0; i < all.length; i++) {
      f = all[i];
      if (f.cls !== 'entry') continue;
      var d = dirname(f.path);
      if (byDir[d]) continue;
      var b = { dir: d, entryFile: f, files: [] };
      byDir[d] = b;
      buckets.push(b);
    }

    var orphan = [];
    for (i = 0; i < all.length; i++) {
      f = all[i];
      var dir = dirname(f.path);
      var owner = null;
      while (dir) {
        if (byDir[dir]) { owner = byDir[dir]; break; }
        var up = dirname(dir);
        if (up === dir) break;
        dir = up;
      }
      if (owner) owner.files.push(f);
      else orphan.push(f);
    }

    buckets.sort(function (a, b2) { return a.dir.length - b2.dir.length; });
    return { buckets: buckets, all: all, orphan: orphan };
  }

  /* ================= 分组 / 排序 ================= */

  function freqMode(list) {
    var m = Object.create(null), best = null, bestN = 0;
    for (var i = 0; i < list.length; i++) {
      var k = list[i] || '';
      m[k] = (m[k] || 0) + 1;
      if (m[k] > bestN) { bestN = m[k]; best = k; }
    }
    return { value: best, count: bestN };
  }

  function clip(s, n) {
    s = String(s || '');
    return s.length > n ? s.slice(0, n) + '…' : s;
  }

  /** 计算每个 item 的 groupTitle，返回按默认顺序排好的分组 */
  function buildGroups(items) {
    var map = Object.create(null);
    var order = [];
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      if (!map[it.groupKey]) { map[it.groupKey] = []; order.push(it.groupKey); }
      map[it.groupKey].push(it);
    }

    var groups = [];
    for (var g = 0; g < order.length; g++) {
      var key = order[g];
      var list = map[key];
      list.sort(function (a, b) {
        return (a.orderIndex - b.orderIndex) || (a.addedAt - b.addedAt) ||
               a.title.localeCompare(b.title, 'zh-Hans-CN');
      });

      var mode = freqMode(list.map(function (x) { return x.title; }));
      var title = mode.value || '未命名合集';
      if (mode.count < list.length) title = clip(title, 16) + ' 等 ' + list.length + ' 个视频';
      if (list.length === 1) title = list[0].title;

      for (var j = 0; j < list.length; j++) list[j].groupTitle = title;

      var bytes = 0, dur = 0, newest = 0, incomplete = 0, kind = list[0].groupKind;
      for (var k = 0; k < list.length; k++) {
        bytes += list[k].bytes;
        dur += list[k].duration;
        if (list[k].addedAt > newest) newest = list[k].addedAt;
        if (!list[k].complete) incomplete++;
      }
      groups.push({
        key: key,
        title: title,
        kind: kind,
        items: list,
        count: list.length,
        bytes: bytes,
        duration: dur,
        newest: newest,
        incomplete: incomplete
      });
    }
    return groups;
  }

  var SORTS = {
    'order': function (a, b) {
      return (a.orderIndex - b.orderIndex) || (a.addedAt - b.addedAt) ||
             a.title.localeCompare(b.title, 'zh-Hans-CN');
    },
    'added-desc': function (a, b) { return (b.addedAt - a.addedAt) || (b.orderIndex - a.orderIndex); },
    'added-asc': function (a, b) { return (a.addedAt - b.addedAt) || (a.orderIndex - b.orderIndex); },
    'title': function (a, b) {
      return (a.title + a.subTitle).localeCompare(b.title + b.subTitle, 'zh-Hans-CN');
    },
    'size-desc': function (a, b) { return (b.bytes - a.bytes) || (b.orderIndex - a.orderIndex); },
    'size-asc': function (a, b) { return (a.bytes - b.bytes) || (a.orderIndex - b.orderIndex); },
    'duration-desc': function (a, b) { return (b.duration - a.duration) || (b.bytes - a.bytes); },
    'quality-desc': function (a, b) {
      return (qualityRank(b.quality) - qualityRank(a.quality)) || (b.bytes - a.bytes);
    }
  };

  function sortItems(items, mode) {
    var fn = SORTS[mode] || SORTS['order'];
    return items.slice().sort(fn);
  }

  function monthKey(ms) {
    var d = new Date(Number(ms) || 0);
    if (!(d.getTime() > 0)) return '未知时间';
    return d.getFullYear() + ' 年 ' + (d.getMonth() + 1) + ' 月';
  }

  /**
   * 按指定模式分组（返回 [{key,title,subtitle,items,bytes,duration,count,kind}]）
   */
  function groupItems(items, mode) {
    if (mode === 'none') {
      return [{
        key: 'all', title: '', subtitle: '', kind: 'flat',
        items: items, count: items.length,
        bytes: sum(items, 'bytes'), duration: sum(items, 'duration')
      }];
    }
    var groups;
    if (mode === 'collection') {
      groups = buildGroups(items);
    } else {
      var keyFn, titleFn;
      if (mode === 'owner') {
        keyFn = function (it) { return 'owner:' + (it.ownerId || it.owner || '未知UP主'); };
        titleFn = function (it) { return it.owner || '未知 UP 主'; };
      } else if (mode === 'month') {
        keyFn = function (it) { return 'month:' + monthKey(it.addedAt); };
        titleFn = function (it) { return monthKey(it.addedAt); };
      } else if (mode === 'quality') {
        keyFn = function (it) { return 'q:' + it.quality; };
        titleFn = function (it) { return it.qualityLabel; };
      } else {
        keyFn = function () { return 'all'; };
        titleFn = function () { return '全部'; };
      }
      var map = Object.create(null), order = [];
      for (var i = 0; i < items.length; i++) {
        var it = items[i], k = keyFn(it);
        if (!map[k]) { map[k] = { key: k, title: titleFn(it), items: [] }; order.push(k); }
        map[k].items.push(it);
      }
      groups = order.map(function (k) {
        var g = map[k];
        return {
          key: g.key, title: g.title, subtitle: '', kind: mode,
          items: g.items, count: g.items.length,
          bytes: sum(g.items, 'bytes'), duration: sum(g.items, 'duration')
        };
      });
    }
    return groups.sort(function (a, b) {
      if (mode === 'month') return b.title.localeCompare(a.title);
      if (mode === 'quality') {
        return qualityRank(b.items[0] && b.items[0].quality) - qualityRank(a.items[0] && a.items[0].quality);
      }
      if (mode === 'owner') return b.count - a.count;
      return 0;
    });
  }

  function sum(list, field) {
    var t = 0;
    for (var i = 0; i < list.length; i++) t += Number(list[i][field]) || 0;
    return t;
  }

  function statsOf(items) {
    var s = {
      count: items.length, bytes: 0, duration: 0, danmaku: 0,
      incomplete: 0, owners: 0, groups: 0, playable: 0
    };
    var ownerSet = Object.create(null), groupSet = Object.create(null);
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      s.bytes += it.bytes;
      s.duration += it.duration;
      s.danmaku += it.danmakuCount;
      if (!it.complete) s.incomplete++;
      if (it.hasVideo) s.playable++;
      if (it.owner) ownerSet[it.owner] = 1;
      groupSet[it.groupKey] = 1;
    }
    s.owners = Object.keys(ownerSet).length;
    s.groups = Object.keys(groupSet).length;
    return s;
  }

  /** 取出原始文件条目（浏览器用 .file，原生壳用 .path） */
  function mediaEntries(files) {
    var m = pickMedia(files);
    var e = pickExtras(files);
    return {
      video: m.video || null,
      audio: m.audio || null,
      danmaku: e.danmaku || null,
      cover: e.cover || null,
      merged: m.merged
    };
  }

  /** 从归属文件列表里取出可直接播放的 File 对象 */
  function mediaOf(files) {
    var e = mediaEntries(files);
    return {
      video: e.video ? e.video.file : null,
      audio: e.audio ? e.audio.file : null,
      danmaku: e.danmaku ? e.danmaku.file : null,
      cover: e.cover ? e.cover.file : null,
      merged: e.merged
    };
  }

  /**
   * 从文件头字节识别视频编码。
   * B 站缓存的 video.m4s 是 fMP4，编码 fourcc 出现在 moov 的 stsd sample entry 里。
   * 但 fMP4 常把 moov 放在文件末尾（fragmented），头部可能只有 ftyp + moof。
   * 所以：① 先扫头部四字节 box（ftyp 的 brand）；② 再在整个头部搜 fourcc。
   * base64 = 原生桥 readHead 返回的字节。识别不出返回 null。
   */
  var CODEC_FOURCC = {
    avc1: 'H.264', avc3: 'H.264',
    hvc1: 'HEVC', hev1: 'HEVC',
    av01: 'AV1', vp09: 'VP9',
    'mp4a': null, '.mp4': null, isom: null, iso2: null, dash: null
  };
  // 手机 WebView 里软解吃力程度：1 最轻松，3 最重
  var CODEC_EASE = { 'H.264': 1, 'VP9': 2, 'AV1': 3, 'HEVC': 3 };

  function detectCodec(base64) {
    if (!base64 || typeof atob !== 'function') return null;
    var bin;
    try { bin = atob(base64); } catch (e) { return null; }
    var n = Math.min(bin.length, 65536);
    var best = null, bestEase = 99;
    for (var key in CODEC_FOURCC) {
      var label = CODEC_FOURCC[key];
      if (!label) continue;
      // 搜 fourcc（连续四字节）
      for (var i = 0; i + 3 < n; i++) {
        if (bin.charCodeAt(i) === key.charCodeAt(0) &&
            bin.charCodeAt(i + 1) === key.charCodeAt(1) &&
            bin.charCodeAt(i + 2) === key.charCodeAt(2) &&
            bin.charCodeAt(i + 3) === key.charCodeAt(3)) {
          var ease = CODEC_EASE[label] || 2;
          if (ease < bestEase) { bestEase = ease; best = label; }
          break;
        }
      }
    }
    return best ? { codec: best, ease: bestEase } : null;
  }

  return {
    detectCodec: detectCodec,
    mediaOf: mediaOf,
    mediaEntries: mediaEntries,
    qualityLabel: qualityLabel,
    qualityRank: qualityRank,
    formatBytes: formatBytes,
    formatDuration: formatDuration,
    formatDate: formatDate,
    formatRelative: formatRelative,
    normPath: normPath,
    basename: basename,
    dirname: dirname,
    stableRel: stableRel,
    hash32: hash32,
    classify: classify,
    tryParseJson: tryParseJson,
    parseEntry: parseEntry,
    normalizeFiles: normalizeFiles,
    groupFilesByEntry: groupFilesByEntry,
    buildGroups: buildGroups,
    groupItems: groupItems,
    sortItems: sortItems,
    statsOf: statsOf,
    monthKey: monthKey,
    SORTS: SORTS
  };
});
