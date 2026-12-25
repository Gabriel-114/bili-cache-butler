import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const P = require('../js/parser.js');

let pass = 0, fail = 0;
function eq(actual, expected, msg) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) { pass++; }
  else { fail++; console.log(`✗ ${msg}\n   期望: ${JSON.stringify(expected)}\n   实际: ${JSON.stringify(actual)}`); }
}
function ok(cond, msg) {
  if (cond) pass++;
  else { fail++; console.log(`✗ ${msg}`); }
}

/* ---------------- 构造模拟缓存目录 ---------------- */
const MB = 1024 * 1024;
const entries = [];

function entry(dir, json, files) {
  entries.push({ dir, json, files });
}

/** 番剧：3 集，同一 season_id */
['第1话 起风了', '第2话 落雨了', '第3话 天晴了'].forEach((t, i) => {
  const dir = `download/1001/c_1000${i + 1}`;
  entry(dir, {
    media_type: 4, title: '某个夏日', season_id: 1001,
    ep: { episode_index: i + 1, index_title: t, av_id: 500 + i, cid: 600 + i, cover: '' },
    owner_name: '某工作室', owner_id: 777, total_bytes: 400 * MB,
    prefered_video_quality: 80, total_time_milli: 1440000, create_time: 1700000000000 + i * 1000,
    is_completed: true, danmaku_count: 1200
  }, { video: 380 * MB, audio: 19 * MB, danmaku: 1 * MB });
});

/** 多 P 视频：entry 在 c_ 目录，媒体在清晰度子目录 80/ */
[1, 2, 3].forEach(p => {
  const dir = `download/999/c_9990${p}`;
  entry(dir, {
    media_type: 2, title: '硬核科普合集', av_id: 999, cid: 900 + p, bvid: 'BV1xx411c7mD',
    page_data: { cid: 900 + p, page: p, part: `P${p} 第${p}部分`, download_title: '硬核科普合集', download_subtitle: `P${p} 第${p}部分` },
    owner_name: '科普菌', owner_id: 888, total_bytes: 200 * MB, prefered_video_quality: 64,
    total_time_milli: 600000, create_time: 1690000000000 + p * 1000, is_completed: true
  }, { video: 190 * MB, audio: 9 * MB }, ['80/']);
});

/** 单集视频 + 带本地封面 */
entry('download/888/c_88801', {
  media_type: 2, title: '单集视频', av_id: 888, cid: 88801, bvid: 'BV1yy411c7mE',
  page_data: { page: 1, part: '单集视频' }, owner_name: '路人甲', owner_id: 111,
  total_bytes: 100 * MB, prefered_video_quality: 120, total_time_milli: 125000,
  create_time: 1650000000000, is_completed: true, cover: 'http://i0.hdslb.com/bfs/x.jpg'
}, { video: 95 * MB, audio: 5 * MB, cover: 200 * 1024 });

/** 未下载完 */
entry('download/777/c_77701', {
  media_type: 2, title: '没下完的视频', av_id: 777, cid: 77701, bvid: '', page_data: { page: 1 },
  owner_name: '断网侠', total_bytes: 500 * MB, prefered_video_quality: 32,
  total_time_milli: 800000, create_time: 1600000000000, is_completed: true
}, { video: 100 * MB, audio: 2 * MB });

/** 合并型单文件 mp4 */
entry('download/666/c_66601', {
  media_type: 2, title: '合并缓存', av_id: 666, cid: 66601, page_data: { page: 1 },
  owner_name: '另类缓存', total_bytes: 50 * MB, prefered_video_quality: 80,
  total_time_milli: 300000, create_time: 1710000000000
}, { videomp4: 50 * MB });

/** 损坏的 entry.json */
entry('download/555/c_55501', null, {});

/* 展开成文件列表 */
const rawFiles = [];
for (const e of entries) {
  if (e.json !== null) {
    rawFiles.push({ path: `${e.dir}/entry.json`, name: 'entry.json', size: 2048, file: { text: JSON.stringify(e.json) } });
  } else {
    rawFiles.push({ path: `${e.dir}/entry.json`, name: 'entry.json', size: 100, file: { text: '{broken json,,,' } });
  }
  const prefix = e.subPrefix || '';
  const f = e.files || {};
  if (f.video) rawFiles.push({ path: `${e.dir}/video.m4s`, name: 'video.m4s', size: f.video, file: {} });
  if (f.audio) rawFiles.push({ path: `${e.dir}/audio.m4s`, name: 'audio.m4s', size: f.audio, file: {} });
  if (f.videomp4) rawFiles.push({ path: `${e.dir}/video.mp4`, name: 'video.mp4', size: f.videomp4, file: {} });
  if (f.danmaku) rawFiles.push({ path: `${e.dir}/danmaku.xml`, name: 'danmaku.xml', size: f.danmaku, file: {} });
  if (f.cover) rawFiles.push({ path: `${e.dir}/cover.jpg`, name: 'cover.jpg', size: f.cover, file: {} });
}

/* 多 P 的媒体放在 80/ 子目录 */
for (const e of entries.filter(x => x.dir.startsWith('download/999/'))) {
  const f = e.files || {};
  rawFiles.push({ path: `${e.dir}/80/video.m4s`, name: 'video.m4s', size: f.video, file: {} });
  rawFiles.push({ path: `${e.dir}/80/audio.m4s`, name: 'audio.m4s', size: f.audio, file: {} });
}
// 上面循环里已经 push 了根目录下的，会重复计数，这里去掉重复的
for (let i = rawFiles.length - 1; i >= 0; i--) {
  const p = rawFiles[i].path;
  if (p.startsWith('download/999/') && !p.includes('/80/') && (p.endsWith('video.m4s') || p.endsWith('audio.m4s'))) {
    rawFiles.splice(i, 1);
  }
}

/* ---------------- 执行扫描 ---------------- */
const { buckets, orphan } = P.groupFilesByEntry(rawFiles);
eq(buckets.length, 10, '识别出 10 个 entry.json 目录');
eq(orphan.length, 0, '没有游离文件');

const items = [];
for (const b of buckets) {
  const it = P.parseEntry(b.entryFile.file.text, b.dir, b.files);
  if (it) items.push(it);
}
eq(items.length, 9, '9 个可解析条目（1 个损坏被跳过）');

const byId = Object.fromEntries(items.map(i => [i.title + '|' + (i.subTitle || ''), i]));

/* 番剧 */
const ep2 = items.find(i => i.subTitle === '第2话 落雨了');
ok(!!ep2, '番剧集名字段来自 ep.index_title');
eq(ep2.isEp, true, '识别为番剧集');
eq(ep2.orderIndex, 2, '番剧集数顺序');
eq(ep2.qualityLabel, '1080P', '清晰度 80 → 1080P');
ok(ep2.danmakuCount === 1200, '弹幕数解析');
ok(ep2.hasDanmaku, '识别本地弹幕文件');

/* 多 P */
const p3 = items.find(i => i.subTitle === 'P3 第3部分');
ok(!!p3, '分 P 副标题');
eq(p3.qualityLabel, '720P', '清晰度 64 → 720P');
ok(p3.bytes > 190 * MB, `分 P 媒体合计大小（实际 ${p3.bytes}）`);
eq(p3.hasAudio, true, '深度 2 层的音轨被正确归属');
eq(p3.id, 'b:BV1xx411c7mD:903', 'id 优先用 bvid+cid');
eq(p3.complete, true, '完整下载判定');

/* 单集 + 封面 */
const single = items.find(i => i.title === '单集视频');
eq(single.subTitle, '', '单集不显示多余副标题');
eq(single.qualityLabel, '4K', '清晰度 120 → 4K');
ok(single.hasLocalCover, '识别本地封面');
eq(single.groupKey, 'av:888', '单集分组键');

/* 未完成 */
const inc = items.find(i => i.title === '没下完的视频');
eq(inc.complete, false, '总大小明显不足 → 标记未完成');
eq(inc.qualityLabel, '480P', '清晰度 32 → 480P');

/* 合并型 */
const merged = items.find(i => i.title === '合并缓存');
eq(merged.merged, true, '单文件缓存标记为合并型');
eq(merged.hasAudio, false, '合并型无独立音轨');

/* 分组 */
const groups = P.buildGroups(items);
eq(groups.length, 5, '5 个分组（season:1001 + av:666/777/888/999）');

const seasonGroup = groups.find(g => g.key === 'season:1001');
eq(seasonGroup.count, 3, '番剧分组 3 集');
eq(seasonGroup.title, '某个夏日', '番剧分组标题 = 共同标题');
eq(seasonGroup.items.map(i => i.orderIndex), [1, 2, 3], '分组内按集数排序');
eq(seasonGroup.items[0].groupTitle, '某个夏日', '回写 groupTitle');

const av999 = groups.find(g => g.key === 'av:999');
eq(av999.count, 3, '多 P 归入同一分组');
eq(av999.items.map(i => i.page), [1, 2, 3], '多 P 按 P 号排序');

/* 排序 */
const bySize = P.sortItems(items, 'size-desc');
ok(bySize[0].bytes >= bySize[1].bytes, '按体积倒序');
const byQuality = P.sortItems(items, 'quality-desc');
eq(byQuality[0].qualityLabel, '4K', '按清晰度倒序首位是 4K');
const byTitle = P.sortItems(items, 'title');
ok(typeof byTitle[0].title === 'string', '按标题排序不报错');

/* 分组模式 */
const gOwner = P.groupItems(items, 'owner');
eq(gOwner.length, 5, '按 UP 主分组 5 组');
const gMonth = P.groupItems(items, 'month');
ok(gMonth.length >= 2, '按月份分组');
const gNone = P.groupItems(items, 'none');
eq(gNone[0].count, 9, '不分组时全部在一组');
const gQ = P.groupItems(items, 'quality');
eq(gQ[0].title, '4K', '按清晰度分组首位 4K');

/* 统计 */
const st = P.statsOf(items);
eq(st.count, 9, '统计条目数');
eq(st.incomplete, 1, '统计未完成数');
eq(st.owners, 5, '统计 UP 主数');
ok(st.bytes > 0 && st.duration > 0, '统计体积与时长');

/* 格式化 */
eq(P.formatBytes(0), '0 B', 'formatBytes 0');
eq(P.formatBytes(1536), '1.5 KB', 'formatBytes 1.5KB');
eq(P.formatBytes(400 * MB), '400 MB', 'formatBytes 400MB');
eq(P.formatDuration(60000), '1:00', 'formatDuration 1 分钟');
eq(P.formatDuration(3725000), '1:02:05', 'formatDuration 1 小时');
eq(P.formatDuration(0), '--:--', 'formatDuration 0');

/* 路径稳定：不同根目录选择，id 一致 */
eq(P.stableRel('download/999/c_99901/80'), '999/c_99901/80', '剥离 download 前缀');
eq(P.stableRel('Android/data/tv.danmaku.bili/download/999/c_99901'), '999/c_99901', '剥离深层前缀');
eq(P.stableRel('Download/999/c_99901'), '999/c_99901', 'download 大小写不敏感');
eq(
  P.stableRel('tv.danmaku.bili/download/a/b'),
  P.stableRel('download/a/b'),
  '不同选区得到同一相对路径'
);

/* 文件夹名兜底 */
const fallback = P.parseEntry(JSON.stringify({ title: '', total_bytes: 1 }), 'download/1/c_2', []);
eq(fallback.title, 'c_2', '无标题时用目录名兜底');
eq(fallback.groupKey, 'dir:' + P.hash32('1'), '无 avid 时用目录分组');

/* 损坏文件 */
eq(P.tryParseJson('{broken'), null, '损坏 JSON 返回 null');

console.log(`\n${fail === 0 ? '✅' : '❌'} 通过 ${pass} 项，失败 ${fail} 项`);
process.exit(fail === 0 ? 0 : 1);
