#!/usr/bin/env node
// CMU 全量 BVH 动作库导入：E:\工作积累\虚拟人模型\cmu_full → models/其他模型/bvh/
//
//   node scripts/import-cmu-bvh.mjs [--dry-run] [--force] [--subjects 01,02,05] [--src <dir>]
//
// 目标目录格式与 public/models/bvh 同构（一动作一目录）：
//   models/其他模型/bvh/cmu_<NN>_<TT>/{motion.bvh, motion.json}
// motion.json 由 CMU_Mocap_INDEX.md 生成：en=索引英文描述（回退主体标题），
// zh=词表启发式翻译（半数以上词命中才拼中文，否则回退英文），group=类别映射
// （Dance→dance、Martial/Combat→martial、其余→locomotion）。
// 去重：天籁在用 48 take（解析 scripts/migrate-bvh-layout.mjs REGISTRY，唯一事实源）
// + 内容重复 3 take（14_02/61_01/61_02，与在用 take 同内容连续拍摄）；
// 历史「已剔除/精简」的独立内容（12_04 太极等）照常导入——本目录是完整收藏池。
// 校验口径同 downloadIdleBvh.mjs：HIERARCHY 头 + ≥10KB。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const SRC_DEFAULT = 'E:\\工作积累\\虚拟人模型\\cmu_full';
const DEST = path.join(root, 'models', '其他模型', 'bvh');
const MIN_VALID_BYTES = 10_000;
/** 与在用 take 同内容的连续拍摄 take（public/models/bvh/README.md「已剔除」表） */
const CONTENT_DUP_TAKES = new Set(['14_02', '61_01', '61_02']);

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const force = args.includes('--force');
const subjectsArg = args.find((a) => /^--subjects=/.test(a))?.split('=')[1]
  || (args.includes('--subjects') ? args[args.indexOf('--subjects') + 1] : undefined);
const subjectFilter = subjectsArg
  ? new Set(subjectsArg.split(',').map((s) => String(Number(s.replace(/\D/g, '')))))
  : null;
const srcArg = args.find((a) => /^--src=/.test(a))?.split('=')[1]
  || (args.includes('--src') ? args[args.indexOf('--src') + 1] : undefined);
const src = path.resolve(srcArg || SRC_DEFAULT);

// ---------- 1. 天籁在用 take 排除集（migrate-bvh-layout.mjs REGISTRY 唯一事实源） ----------
function loadUsedTakes() {
  const regPath = path.join(root, 'scripts', 'migrate-bvh-layout.mjs');
  const text = fs.readFileSync(regPath, 'utf8');
  const used = new Set();
  for (const m of text.matchAll(/file:\s*'(\d+)_(\d+)\.bvh'/g)) {
    used.add(`${Number(m[1])}_${Number(m[2])}`); // 数值归一（05_02 与 5_2 等价）
  }
  if (used.size === 0) throw new Error('REGISTRY 解析到 0 条——migrate-bvh-layout.mjs 格式变了？');
  return used;
}

// ---------- 2. CMU_Mocap_INDEX.md 解析 ----------
function parseIndex(indexMd) {
  const lines = indexMd.split(/\r?\n/);

  // 类别表：| **Walk — standard** | [2](data/002) [7](data/007) ... |  → 主体号→类别
  const categoryBySubject = new Map();
  for (const line of lines) {
    const m = line.match(/^\|\s*\*\*(.+?)\*\*\s*\|\s*(.+?)\s*\|\s*$/);
    if (!m) continue;
    for (const link of m[2].matchAll(/\[(\d+)\]\(data\/(\d{3})\)/g)) {
      const subject = String(Number(link[2]));
      if (!categoryBySubject.has(subject)) categoryBySubject.set(subject, m[1]); // 首个类别优先
    }
  }

  // 逐主体小节：### [#1](data/001) — Playground (climb, swing, hang) + `NN_TT`(±范围) 描述
  const titleBySubject = new Map();
  const descByTake = new Map(); // "NN_TT"(数值归一) -> 英文描述
  let currentSubject = null;
  let currentTitle = null;
  let body = [];
  const flushSubject = () => {
    if (currentSubject == null) return;
    titleBySubject.set(currentSubject, currentTitle);
    for (const seg of body.join(' ').split('·')) {
      const m = seg.trim().match(/^`?(\d+)_(\d+)`?\s*(?:[–—-]\s*(\d+)\s*)?(.*)$/);
      if (!m) continue;
      const nn = Number(m[1]);
      const from = Number(m[2]);
      const to = m[3] ? Number(m[3]) : from;
      // 描述本身可能被反引号包裹（`05_05`-`09` `dance: ...`）——剥掉残留反引号
      const desc = m[4].trim().replace(/^`\s*/, '').replace(/`+$/, '').replace(/[.,;]+$/, '');
      for (let tt = from; tt <= to && tt - from < 100; tt += 1) {
        if (desc && !descByTake.has(`${nn}_${tt}`)) descByTake.set(`${nn}_${tt}`, desc);
      }
    }
  };
  for (const line of lines) {
    const h = line.match(/^###\s+\[#(\d+)\]\(data\/(\d{3})\)\s*[—-]\s*(.+)$/);
    if (h) {
      flushSubject();
      currentSubject = String(Number(h[2]));
      currentTitle = h[3].trim();
      body = [];
    } else if (currentSubject != null) {
      if (line.startsWith('---') || line.startsWith('#')) { flushSubject(); currentSubject = null; }
      else if (line.trim()) body.push(line.trim());
    }
  }
  flushSubject();
  return { categoryBySubject, titleBySubject, descByTake };
}

// ---------- 3. zh 启发式翻译：短语表（先匹配）+ 词表（按命中拼接） ----------
const ZH_PHRASES = [
  [/walk(ing)? forward and backward/, '前后走'],
  [/walk(ing)? (on )?(through )?obstacles/, '绕障碍走'],
  [/walk(ing)? backward/, '后退走'],
  [/walk(ing)? forward/, '前行走'],
  [/slow walk/, '慢走'],
  [/brisk|quick(ly)? walk/, '快走'],
  [/run(ning)? backward/, '后退跑'],
  [/run(ning)? forward/, '向前跑'],
  [/jumping jacks?/, '开合跳'],
  [/tai ?chi/, '太极'],
  [/sword(fight|play|s)?/, '剑术'],
  [/monkey bars?/, '攀爬架'],
  [/pull[ -]?ups?/, '引体向上'],
  [/push[ -]?ups?/, '俯卧撑'],
  [/sit[ -]?ups?/, '仰卧起坐'],
  [/chin[ -]?ups?/, '引体向上'],
  [/kick(ing)? (the )?ball/, '踢球'],
  [/shoot(ing)?|shot(ing)?/, '投篮'],
  [/basket ?ball|hoop/, '篮球'],
  [/dribbl(e|ing)/, '运球'],
  [/base ?ball/, '棒球'],
  [/foot ?ball/, '足球'],
  [/soccer/, '足球'],
  [/volley ?ball/, '排球'],
  [/tennis/, '网球'],
  [/bowling/, '保龄球'],
  [/golf/, '高尔夫'],
  [/swim(ming)?/, '游泳'],
  [/box(ing|er)?/, '拳击'],
  [/karate/, '空手道'],
  [/wrestl(e|ing)/, '摔跤'],
  [/fight(ing)?/, '格斗'],
  [/ballet/, '芭蕾'],
  [/salsa/, '萨尔萨'],
  [/indian (dance|style)/, '印度舞'],
  [/break ?danc/, '霹雳舞'],
  [/moon ?walk/, '太空步'],
  [/charleston/, '查尔斯顿'],
  [/swing (dance|dancing)/, '摇摆舞'],
  [/modern dance/, '现代舞'],
  [/folk dance/, '民间舞'],
  [/cartwheel/, '侧手翻'],
  [/back ?flip/, '后空翻'],
  [/front ?flip|frontflip/, '前空翻'],
  [/hand ?flip/, '手翻'],
  [/side ?flip/, '侧空翻'],
  [/hand ?stand/, '倒立'],
  [/somersault|roll(ing)? (forward|backward)/, '翻滚'],
  [/gymnastic/, '体操'],
  [/acrobat/, '杂技'],
  [/dance|dancing/, '舞蹈'],
  [/kick(ing)?/, '踢腿'],
  [/punch(ing|es)?/, '出拳'],
  [/march(ing)?/, '行军'],
  [/jump and (reach|balance)/, '跳跃平衡'],
  [/jump(ing)? (forward|backward|in place|up|down|side)/, '跳跃'],
  [/run(ning)? (and|&) (jump|walk)/, '跑跳组合'],
  [/run(ning)?/, '跑步'],
  [/jog(ging)?/, '慢跑'],
  [/hop(ping)?/, '单脚跳'],
  [/leap(ing)?/, '跨跳'],
  [/jump(ing)?/, '跳跃'],
  [/climb(ing)?/, '攀爬'],
  [/crawl(ing)?/, '爬行'],
  [/walk(ing)? (in )?circles?/, '绕圈走'],
  [/figure ?(8|eight)/, '8字走'],
  [/walk(ing)?/, '走路'],
  [/step(ping)?/, '踏步'],
  [/turn(ing)? around/, '转身'],
  [/spin(ning)?|pirouette/, '旋转'],
  [/sway(ing)?/i, '摆动'],
  [/bend(ing)? (down|over)?/, '弯腰'],
  [/squat(ting)?/, '下蹲'],
  [/sit(ting)? (down|on)?/, '坐下'],
  [/stand(ing)? up/, '起身'],
  [/stand(ing)?/, '站立'],
  [/lift(ing)?/, '提物'],
  [/carry(ing)?/, '搬运'],
  [/pick(ing)? up/, '捡起'],
  [/put(ting)? (down|on)/, '放置'],
  [/throw(ing)?/, '投掷'],
  [/catch(ing)?/, '接物'],
  [/toss(ing)?/, '抛掷'],
  [/wash(ing)?/, '清洗'],
  [/clean(ing)?|sweep(ing)?|mop(ping)?|dust(ing)?/i, '打扫'],
  [/brush(ing)?/i, '刷'],
  [/cook(ing)?/i, '烹饪'],
  [/eat(ing)?/i, '进食'],
  [/drink(ing)?/i, '喝水'],
  [/shav(ing|e)/i, '刮脸'],
  [/stretch(ing)?/i, '伸展'],
  [/yawn(ing)?/i, '打哈欠'],
  [/sneak(ing)?|stealth/i, '潜行'],
  [/crawl/, '爬行'],
  [/wounded|injur/i, '受伤'],
  [/drunk/i, '醉酒'],
  [/pregnant/i, '孕妇'],
  [/play ?ground|jungle gym/i, '游乐场'],
  [/swing(ing)? on/i, '荡'],
  [/hang(ing)?/, '悬挂'],
  [/dangl(e|ing)/, '悬荡'],
  [/exercise|work ?out/i, '健身'],
  [/warm ?up/i, '热身'],
  [/yoga/i, '瑜伽'],
  [/greeting|shake?ing? hands?/i, '握手'],
  [/waving|wave hello/i, '挥手'],
  [/point(ing)?/i, '指向'],
  [/reach(ing)?/i, '伸手'],
  [/rifle|gun/i, '持枪'],
  [/mimic|pantomime|imitat/i, '模仿'],
  [/sign ?language/i, '手语'],
  [/various|misc|mixed|general/i, '综合'],
  [/human behavior|everyday/i, '日常行为'],
  [/animal/i, '动物模仿'],
  [/nursery|children|child/i, '童谣'],
  [/stairs?|steps? (up|down)/i, '楼梯'],
  [/uneven terrain/i, '崎岖地面'],
  [/in place/i, '原地'],
  [/forward/i, '前进'],
  [/backward/i, '后退'],
  [/sideways|side ?ways|lateral/i, '侧向'],
  [/balanc(e|ing)/i, '平衡'],
];

function zhFromDesc(desc) {
  const lower = desc.toLowerCase();
  const hits = [];
  for (const [re, zh] of ZH_PHRASES) {
    if (re.test(lower) && !hits.includes(zh)) hits.push(zh);
    if (hits.length >= 4) break;
  }
  return hits.length > 0 ? hits.slice(0, 3).join('·') : null;
}

function groupFromCategory(category) {
  if (!category) return 'locomotion';
  if (/dance|ballet/i.test(category)) return 'dance';
  if (/martial|combat|wrestl/i.test(category)) return 'martial';
  return 'locomotion';
}

// ---------- 4. 主流程 ----------
const dataDir = path.join(src, 'data');
const indexMdPath = path.join(src, 'CMU_Mocap_INDEX.md');
if (!fs.existsSync(dataDir)) { console.error(`[import-cmu] 源数据目录不存在: ${dataDir}`); process.exit(1); }
if (!fs.existsSync(indexMdPath)) { console.error(`[import-cmu] 索引文件不存在: ${indexMdPath}`); process.exit(1); }

const usedTakes = loadUsedTakes();
const { categoryBySubject, titleBySubject, descByTake } = parseIndex(fs.readFileSync(indexMdPath, 'utf8'));

let imported = 0, skippedExisting = 0, excludedUsed = 0, excludedDup = 0, failed = 0, noIndex = 0;
const subjectDirs = fs.readdirSync(dataDir, { withFileTypes: true }).filter((e) => e.isDirectory());

for (const sdir of subjectDirs) {
  const subject = String(Number(sdir.name));
  if (subjectFilter && !subjectFilter.has(subject)) continue;
  const category = categoryBySubject.get(subject) ?? '';
  const group = groupFromCategory(category);
  const title = titleBySubject.get(subject) ?? '';

  for (const f of fs.readdirSync(path.join(dataDir, sdir.name))) {
    const m = f.match(/^(\d+)_(\d+)\.bvh$/i);
    if (!m) continue;
    const key = `${Number(m[1])}_${Number(m[2])}`;
    const id = `cmu_${m[1].padStart(2, '0')}_${m[2].padStart(2, '0')}`;
    const destDir = path.join(DEST, id);
    if (fs.existsSync(destDir) && !force) { skippedExisting += 1; continue; }
    if (usedTakes.has(key)) { excludedUsed += 1; continue; }
    if (CONTENT_DUP_TAKES.has(`${m[1]}_${m[2]}`)) { excludedDup += 1; continue; }

    const srcFile = path.join(dataDir, sdir.name, f);
    let ok = true;
    try {
      const st = fs.statSync(srcFile);
      const fd = fs.openSync(srcFile, 'r');
      const head = Buffer.alloc(16);
      fs.readSync(fd, head, 0, 16, 0);
      fs.closeSync(fd);
      if (st.size < MIN_VALID_BYTES || !head.toString('utf8').startsWith('HIERARCHY')) ok = false;
    } catch { ok = false; }
    if (!ok) { failed += 1; console.warn(`invalid (skip): ${sdir.name}/${f}`); continue; }

    // en 兜底链：索引逐 take 描述 → 主体小节标题 → 类别名（截掉「— 细分」后缀）→ take 号
    const categoryShort = category ? category.replace(/\s*[—-]\s*.*$/, '').trim() : '';
    const en = descByTake.get(key) || title || categoryShort || `CMU take ${m[1]}_${m[2]}`;
    if (!descByTake.has(key) && !title && !categoryShort) noIndex += 1;
    const zh = zhFromDesc(descByTake.get(key) ?? title ?? categoryShort) ?? en;
    const motionJson = { id, zh, en, group };

    if (!dryRun) {
      fs.mkdirSync(destDir, { recursive: true });
      fs.copyFileSync(srcFile, path.join(destDir, 'motion.bvh'));
      fs.writeFileSync(path.join(destDir, 'motion.json'), JSON.stringify(motionJson, null, 2) + '\n');
    }
    imported += 1;
  }
}

console.log(
  `[import-cmu] imported=${imported} skippedExisting=${skippedExisting} excludedUsed=${excludedUsed}`
    + ` excludedDup=${excludedDup} failed=${failed} noIndex=${noIndex} subjects=${subjectDirs.length}${dryRun ? ' (dry-run)' : ''}`,
);
