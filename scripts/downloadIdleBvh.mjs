#!/usr/bin/env node
// 下载 CMU"原地站立小动作"BVH（idle 组，按目录化布局落盘）。
// 取自受试者 139（环顾/换重心）、140（idle）——官方索引核实的真实站立片段；
// 受试者 141 系列（跑/跳/抛接主题）不适用，勿补录。
// 落盘格式（一动作一目录）：public/models/bvh/<id>/{motion.bvh, motion.json}
// （motion.bvh 缺失时下载；motion.json 缺失时自动生成，已存在不覆盖）
// 用法：node scripts/downloadIdleBvh.mjs
// 网络无法直连 GitHub 时可开 VPN 后重试；脚本会依次尝试多个镜像源。
// 文件用途与编号含义见 public/models/bvh/README.md。

import { createWriteStream, existsSync, statSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';

// CMU 原始文件 → 目标动作目录（id/中英文名与仓库内既有 motion.json 一致）
const ENTRIES = [
  { file: '139_01.bvh', id: 'idle_look_around', zh: '环顾四周', en: 'Look Around' },
  { file: '139_02.bvh', id: 'idle_weight_shift', zh: '重心换脚', en: 'Shifting Weight' },
  { file: '140_06.bvh', id: 'idle_soft_a', zh: '站立小动作 A', en: 'Idle A' },
  { file: '140_07.bvh', id: 'idle_soft_b', zh: '站立小动作 B', en: 'Idle B' },
];

const REPO = 'konyshevgmbh/cmu-mocap';
// 文件名前缀即受试者编号（139/140/141），仓库路径为 data/{subject}/{file}
const MIRRORS = [
  (f) => `https://raw.githubusercontent.com/${REPO}/master/data/${f.split('_')[0]}/${f}`,
  (f) => `https://fastly.jsdelivr.net/gh/${REPO}@master/data/${f.split('_')[0]}/${f}`,
  (f) => `https://gcore.jsdelivr.net/gh/${REPO}@master/data/${f.split('_')[0]}/${f}`,
  (f) => `https://ghfast.top/https://raw.githubusercontent.com/${REPO}/master/data/${f.split('_')[0]}/${f}`,
];

const BVH_ROOT = path.resolve(process.cwd(), 'public/models/bvh');
const MIN_VALID_BYTES = 10_000; // 正常 CMU BVH 至少几十 KB；过小视为损坏

async function fetchWithTimeout(url, ms = 60_000) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), ms);
  try {
    return await fetch(url, { signal: ac.signal });
  } finally {
    clearTimeout(t);
  }
}

async function downloadOne(entry) {
  for (const mirror of MIRRORS) {
    const url = mirror(entry.file);
    try {
      const res = await fetchWithTimeout(url);
      if (!res.ok) {
        console.warn(`  [skip] ${url} -> HTTP ${res.status}`);
        continue;
      }
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < MIN_VALID_BYTES || !buf.subarray(0, 64).toString('ascii').toUpperCase().includes('BVH')) {
        console.warn(`  [skip] ${url} -> 内容异常 (${buf.length} bytes)`);
        continue;
      }
      const dir = path.join(BVH_ROOT, entry.id);
      await mkdir(dir, { recursive: true });
      const out = path.join(dir, 'motion.bvh');
      const ws = createWriteStream(out);
      await new Promise((resolve, reject) => {
        ws.on('error', reject);
        ws.on('finish', resolve);
        ws.write(buf);
        ws.end();
      });
      // 元数据缺失时自动生成（已存在不覆盖，保留手工编辑）
      const metaPath = path.join(dir, 'motion.json');
      if (!existsSync(metaPath)) {
        await writeFile(metaPath, JSON.stringify({ id: entry.id, zh: entry.zh, en: entry.en, group: 'idle' }, null, 2) + '\n');
        console.log(`  [meta] ${entry.id}/motion.json generated`);
      }
      console.log(`  [ok]   ${entry.id}/motion.bvh <- ${new URL(url).host} (${(buf.length / 1024).toFixed(0)} KB)`);
      return true;
    } catch (e) {
      const reason = e?.cause?.code || e?.name || e?.message;
      console.warn(`  [fail] ${new URL(url).host} -> ${reason}`);
    }
  }
  return false;
}

const bvhValid = (entry) => {
  try {
    const p = path.join(BVH_ROOT, entry.id, 'motion.bvh');
    return existsSync(p) && statSync(p).size >= MIN_VALID_BYTES;
  } catch {
    return false;
  }
};

const existing = ENTRIES.filter(bvhValid).map((e) => e.id);
if (existing.length) console.log(`已存在（跳过）: ${existing.join(', ')}`);

const todo = ENTRIES.filter((e) => !bvhValid(e));
if (!todo.length) {
  console.log('全部 idle BVH 文件已就绪。');
  process.exit(0);
}

console.log(`开始下载 ${todo.length} 个文件到 ${BVH_ROOT}/<id>/motion.bvh`);
let ok = 0;
for (const entry of todo) {
  if (await downloadOne(entry)) ok += 1;
}

console.log(`\n完成：${ok}/${todo.length} 成功。`);
if (ok < todo.length) {
  console.log('部分失败：可开启 VPN 后重新运行本脚本（已下载的会自动跳过）。');
  process.exit(1);
}
