#!/usr/bin/env node
// 一次性迁移脚本（BVH 目录化）：把 public/models/bvh/cmu_dance/ 扁平布局
// 迁移为「一动作一目录 + motion.json 元数据」：
//   public/models/bvh/<id>/{motion.bvh, motion.json}
//
// 已在 2026-09 迁移完成后不再需要；保留仅作历史参考（幂等：目标目录已
// 存在则跳过，可安全重复执行）。
//
// 内容来源：旧 src/main/libs/bvhMotions.ts 的 BVH_MOTIONS 常量（48 项）。
// 两个未登记文件（94_01.bvh / 94_05.bvh）直接删除（git 历史可找回）。

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BVH_ROOT = path.resolve(__dirname, '..', 'public', 'models', 'bvh');
const OLD_DIR = path.join(BVH_ROOT, 'cmu_dance');

// 旧注册表快照（id/file/zh/en/group 与迁移时的 bvhMotions.ts 完全一致）
const REGISTRY = [
  // dance
  { id: 'ballet_spin', file: '05_02.bvh', zh: '芭蕾·挥臂旋转', en: 'Ballet: Pirouettes', group: 'dance' },
  { id: 'ballet_a', file: '05_03.bvh', zh: '芭蕾·侧展转身', en: 'Ballet: Arabesque & Turn', group: 'dance' },
  { id: 'ballet_b', file: '05_04.bvh', zh: '芭蕾·侧展后弯', en: 'Ballet: Arabesque & Backbend', group: 'dance' },
  { id: 'ballet_long', file: '05_18.bvh', zh: '芭蕾·长组合', en: 'Ballet Long Combo', group: 'dance' },
  { id: 'modern_poses', file: '49_09.bvh', zh: '现代舞·高举侧展', en: 'Modern: Arms High', group: 'dance' },
  { id: 'modern_combo', file: '49_10.bvh', zh: '现代舞·侧展折叠', en: 'Modern: Fold-in', group: 'dance' },
  { id: 'whirl_dance', file: '55_01.bvh', zh: '旋转舞', en: 'Whirl Dance', group: 'dance' },
  { id: 'party_dance_long', file: '15_05.bvh', zh: '复古派对舞·长段', en: 'Long Party Dance', group: 'dance' },
  { id: 'salsa_1', file: '60_01.bvh', zh: '萨尔萨舞', en: 'Salsa', group: 'dance' },
  { id: 'side_flip', file: '90_08.bvh', zh: '侧空翻', en: 'Side Flip', group: 'dance' },
  { id: 'hand_flip', file: '90_09.bvh', zh: '前手翻', en: 'Forward Hand Flip', group: 'dance' },
  { id: 'mj_style_1', file: '131_01.bvh', zh: 'MJ 风格·走停步一', en: 'MJ Walk Stop 1', group: 'dance' },
  { id: 'mj_style_2', file: '131_02.bvh', zh: 'MJ 风格·走停步二', en: 'MJ Walk Stop 2', group: 'dance' },
  // martial
  { id: 'boxing_workout', file: '13_17.bvh', zh: '拳击', en: 'Boxing', group: 'martial' },
  { id: 'punches_1', file: '14_01.bvh', zh: '组合拳', en: 'Punch Combo', group: 'martial' },
  { id: 'backstep_punch', file: '76_01.bvh', zh: '后退出拳', en: 'Backstep Punch', group: 'martial' },
  { id: 'feint_attack', file: '76_02.bvh', zh: '假动作攻击', en: 'Feint Attack', group: 'martial' },
  { id: 'jump_kick_punch', file: '86_01.bvh', zh: '跳跃踢打', en: 'Jump Kick & Punch', group: 'martial' },
  { id: 'karate_kata', file: '135_01.bvh', zh: '空手道·拔塞型', en: 'Karate: Bassai', group: 'martial' },
  { id: 'karate_empi', file: '135_02.bvh', zh: '空手道·燕飞型', en: 'Karate: Empi', group: 'martial' },
  { id: 'karate_heian', file: '135_06.bvh', zh: '空手道·平安初段', en: 'Karate: Heian Shodan', group: 'martial' },
  { id: 'combat_flips', file: '144_01.bvh', zh: '格斗·侧手翻', en: 'Combat: Cartwheels', group: 'martial' },
  // locomotion
  { id: 'walk', file: '07_01.bvh', zh: '走路', en: 'Walking', group: 'locomotion' },
  { id: 'run', file: '09_01.bvh', zh: '跑步', en: 'Running', group: 'locomotion' },
  { id: 'jump', file: '16_01.bvh', zh: '跳跃', en: 'Jumping', group: 'locomotion' },
  { id: 'steady_walk', file: '35_01.bvh', zh: '匀速走', en: 'Steady Walk', group: 'locomotion' },
  { id: 'warmup_rom', file: '103_02.bvh', zh: '热身·关节活动', en: 'Warm-up ROM', group: 'locomotion' },
  { id: 'basketball_turn', file: '78_01.bvh', zh: '篮球·急转身', en: 'Basketball: Tight Turn', group: 'locomotion' },
  { id: 'basketball_shoot', file: '06_14.bvh', zh: '篮球·运球投篮', en: 'Dribble & Shoot', group: 'locomotion' },
  { id: 'golf_swing', file: '64_01.bvh', zh: '高尔夫挥杆', en: 'Golf Swing', group: 'locomotion' },
  { id: 'baseball_pitch', file: '124_02.bvh', zh: '棒球投球', en: 'Baseball Pitch', group: 'locomotion' },
  { id: 'casual_walk', file: '91_04.bvh', zh: '日常散步走', en: 'Casual Walk', group: 'locomotion' },
  { id: 'mummy_figure8', file: '91_08.bvh', zh: '木乃伊走·8字', en: 'Mummy Figure-8', group: 'locomotion' },
  { id: 'brisk_walk', file: '91_22.bvh', zh: '轻快走', en: 'Brisk Walk', group: 'locomotion' },
  { id: 'march_walk', file: '91_19.bvh', zh: '行军走', en: 'March', group: 'locomotion' },
  { id: 'clumsy_walk', file: '142_03.bvh', zh: '笨拙走', en: 'Clumsy Walk', group: 'locomotion' },
  { id: 'depressed_walk', file: '142_05.bvh', zh: '沮丧走', en: 'Depressed Walk', group: 'locomotion' },
  { id: 'elated_walk', file: '142_06.bvh', zh: '欢快走', en: 'Elated Walk', group: 'locomotion' },
  { id: 'elderly_walk', file: '142_07.bvh', zh: '老人走', en: 'Elderly Walk', group: 'locomotion' },
  { id: 'lavish_walk', file: '142_10.bvh', zh: '张扬走', en: 'Lavish Walk', group: 'locomotion' },
  { id: 'scared_walk', file: '142_17.bvh', zh: '害怕走', en: 'Scared Walk', group: 'locomotion' },
  { id: 'sexy_walk', file: '142_18.bvh', zh: '性感走', en: 'Sexy Walk', group: 'locomotion' },
  { id: 'shy_walk', file: '142_19.bvh', zh: '害羞走', en: 'Shy Walk', group: 'locomotion' },
  { id: 'frankenstein_walk', file: '104_03.bvh', zh: '弗兰肯斯坦走', en: 'Frankenstein Walk', group: 'locomotion' },
  // idle
  { id: 'idle_look_around', file: '139_01.bvh', zh: '环顾四周', en: 'Look Around', group: 'idle' },
  { id: 'idle_weight_shift', file: '139_02.bvh', zh: '重心换脚', en: 'Weight Shift', group: 'idle' },
  { id: 'idle_soft_a', file: '140_06.bvh', zh: '站立小动作·A', en: 'Idle Motion A', group: 'idle' },
  { id: 'idle_soft_b', file: '140_07.bvh', zh: '站立小动作·B', en: 'Idle Motion B', group: 'idle' },
];

const UNREGISTERED = ['94_01.bvh', '94_05.bvh'];

const git = (...args) => execFileSync('git', args, { cwd: BVH_ROOT, encoding: 'utf8' }).trim();
// git mv 需要正斜杠相对路径（Windows 反斜杠会被当作转义）
const rel = (p) => path.relative(BVH_ROOT, p).replace(/\\/g, '/');

if (!fs.existsSync(OLD_DIR)) {
  console.log('[migrate-bvh] old cmu_dance/ dir not found — nothing to do.');
  process.exit(0);
}

let moved = 0;
let skipped = 0;
for (const m of REGISTRY) {
  const src = path.join(OLD_DIR, m.file);
  const destDir = path.join(BVH_ROOT, m.id);
  const dest = path.join(destDir, 'motion.bvh');
  const jsonPath = path.join(destDir, 'motion.json');
  if (fs.existsSync(dest)) {
    skipped += 1;
    continue;
  }
  if (!fs.existsSync(src)) {
    console.error(`[migrate-bvh] MISSING source: ${rel(src)}`);
    process.exit(1);
  }
  fs.mkdirSync(destDir, { recursive: true });
  git('mv', rel(src), rel(dest));
  fs.writeFileSync(jsonPath, JSON.stringify({ id: m.id, zh: m.zh, en: m.en, group: m.group }, null, 2) + '\n', 'utf8');
  moved += 1;
  console.log(`moved: ${rel(dest)}`);
}

// README 迁至 bvh 根目录
const readmeSrc = path.join(OLD_DIR, 'README.md');
const readmeDest = path.join(BVH_ROOT, 'README.md');
if (fs.existsSync(readmeSrc) && !fs.existsSync(readmeDest)) {
  git('mv', rel(readmeSrc), rel(readmeDest));
  console.log('moved: README.md');
}

// 未登记文件删除（git 可找回）
for (const f of UNREGISTERED) {
  const p = path.join(OLD_DIR, f);
  if (fs.existsSync(p)) {
    git('rm', '-f', rel(p));
    console.log(`removed (unregistered): ${f}`);
  }
}

// 旧目录清空后移除（git rm/mv 删光跟踪文件时会自动移除空目录，需容错）
if (!fs.existsSync(OLD_DIR)) {
  console.log('old dir cmu_dance/ already gone');
} else {
  const leftovers = fs.readdirSync(OLD_DIR);
  if (leftovers.length === 0) {
    fs.rmdirSync(OLD_DIR);
    console.log('removed empty dir: cmu_dance/');
  } else {
    console.warn(`[migrate-bvh] cmu_dance/ still has ${leftovers.length} entries:`, leftovers.join(', '));
  }
}

console.log(`done: ${moved} moved / ${skipped} skipped / ${REGISTRY.length} total`);
