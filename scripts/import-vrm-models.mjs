#!/usr/bin/env node
// 外部 VRM 模型批量导入：E:\工作积累\虚拟人模型\vrm → models/其他模型/vrm/
//
//   node scripts/import-vrm-models.mjs [--dry-run] [--force] [--src <dir>]
//
// 目标目录格式与 public/models/vrm 同构（一模型一目录）：
//   models/其他模型/vrm/<id>/<id>.vrm      模型本体（重命名为 <id>.vrm）
//                 <id>/vrm.json            { id, displayName, description, file }
//                 <id>/thumb.png           调 capture-vrm-thumbs.mjs 渲染生成
// displayName 由文件名 humanize（keito_a → "Keito A"）；gender 省略（avatarService
// 宽松解析）。与 public/models/vrm、models/精选模型/vrm 同名或同大小的文件跳过
// （避免与天籁内置/精选重复导入）。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const SRC_DEFAULT = 'E:\\工作积累\\虚拟人模型\\vrm';
const DEST = path.join(root, 'models', '其他模型', 'vrm');
/** 与导入目标比对去重的目录（同名或同大小视为已有） */
const DEDUP_ROOTS = [
  path.join(root, 'public', 'models', 'vrm'),
  path.join(root, 'models', '精选模型', 'vrm'),
];

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const force = args.includes('--force');
const srcIdx = args.indexOf('--src');
const src = path.resolve(srcIdx >= 0 ? args[srcIdx + 1] : SRC_DEFAULT);

const humanize = (id) => id
  .split('_')
  .map((tok) => (tok.length <= 1 ? tok.toUpperCase() : tok.charAt(0).toUpperCase() + tok.slice(1)))
  .join(' ');

/** 收集某根目录下全部 .vrm 的 {basename, size}（一层子目录内） */
const collectExisting = (rootDir) => {
  const out = [];
  if (!fs.existsSync(rootDir)) return out;
  for (const e of fs.readdirSync(rootDir, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    for (const f of fs.readdirSync(path.join(rootDir, e.name))) {
      if (f.toLowerCase().endsWith('.vrm')) {
        out.push({ basename: f.toLowerCase(), size: fs.statSync(path.join(rootDir, e.name, f)).size });
      }
    }
  }
  return out;
};

if (!fs.existsSync(src)) {
  console.error(`[import-vrm] 源目录不存在: ${src}`);
  process.exit(1);
}
const existing = DEDUP_ROOTS.flatMap(collectExisting);
const vrmFiles = fs.readdirSync(src).filter((f) => f.toLowerCase().endsWith('.vrm'));
if (vrmFiles.length === 0) {
  console.error(`[import-vrm] 源目录无 .vrm 文件: ${src}`);
  process.exit(1);
}

let imported = 0;
let skipped = 0;
for (const file of vrmFiles) {
  const id = file.replace(/\.vrm$/i, '');
  const size = fs.statSync(path.join(src, file)).size;
  const dupByName = existing.find((e) => e.basename === file.toLowerCase());
  const dupBySize = existing.find((e) => e.size === size);
  const destDir = path.join(DEST, id);
  if (!force && fs.existsSync(destDir)) {
    console.log(`skip (exists): models/其他模型/vrm/${id}`);
    skipped += 1;
    continue;
  }
  if (dupByName || dupBySize) {
    console.log(`skip (dup with tianlai/精选): ${file}${dupByName ? ' 同名' : ' 同大小'}于内置资产`);
    skipped += 1;
    continue;
  }
  console.log(`import: ${file} -> models/其他模型/vrm/${id}/{${id}.vrm, vrm.json}`);
  if (!dryRun) {
    fs.mkdirSync(destDir, { recursive: true });
    fs.copyFileSync(path.join(src, file), path.join(destDir, `${id}.vrm`));
    const vrmJson = {
      id,
      displayName: humanize(id),
      description: '外部导入 VRM 形象',
      file: `${id}.vrm`,
    };
    fs.writeFileSync(path.join(destDir, 'vrm.json'), JSON.stringify(vrmJson, null, 2) + '\n');
  }
  imported += 1;
}

console.log(`[import-vrm] imported=${imported} skipped=${skipped} total=${vrmFiles.length}${dryRun ? ' (dry-run)' : ''}`);

// 缩略图：Electron 渲染生成 thumb.png（--models-dir 指向导入目录，已有 thumb 跳过）
if (imported > 0 && !dryRun) {
  console.log('[import-vrm] generating thumbs ...');
  const r = spawnSync(process.execPath, [path.join('scripts', 'capture-vrm-thumbs.mjs'), '--models-dir', path.join('models', '其他模型', 'vrm')], {
    stdio: 'inherit',
    cwd: root,
  });
  if (r.status !== 0) {
    console.error(`[import-vrm] capture-vrm-thumbs exited ${r.status}（thumb 缺失不影响导入，可重跑）`);
    process.exit(r.status ?? 1);
  }
}
