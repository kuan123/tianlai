// 全量包配置模块：`--config scripts/electron-builder.config.cjs` 时生效。
//
// 默认（TIANLAI_FULL 未置 1）原样导出 electron-builder.json，行为与直接用 JSON 完全一致。
// 全量（TIANLAI_FULL=1，由 run-electron-builder.cjs --full 或自动追加双包时设置）：
//   1. vrm/pets/bvh 走 asar 通道——追加 files FileSet 把 models/精选模型/<kind>/ 叠加进
//      dist/models/<kind>/（electron-builder 按 FileSet 独立拷贝，资产 id 不重叠无冲突，
//      不改 dist/ 源目录，避免毒化后续瘦包构建）；
//   2. asr/tts 走 extraResources 通道——枚举 models/精选模型/{asr,tts}/* 逐目录追加，
//      文件过滤器沿用基底同款；
//   3. 产物名与默认包完全一致（Tianlai-Setup-<version>-x64.exe）——本机安全软件
//      白名单按安装包名放行；全量包改由 run-electron-builder.cjs 落 <output>/full/
//      二级目录与默认包隔离（同名不同目录，latest.json/上传链路只扫 release/ 顶层不受影响）。
// 精选模型目录缺失或全空时直接抛错——防止 models 子模块未 init 时静默打出第二个瘦包。

'use strict';

const fs = require('fs');
const path = require('path');

const base = require('../electron-builder.json');

const CURATED = path.join(__dirname, '..', 'models', '精选模型');

function listKindDirs(kind) {
  const dir = path.join(CURATED, kind);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name);
}

function buildFullConfig() {
  const cfg = JSON.parse(JSON.stringify(base));

  const counts = { vrm: listKindDirs('vrm'), pets: listKindDirs('pets'), bvh: listKindDirs('bvh') };
  if (counts.vrm.length + counts.pets.length + counts.bvh.length === 0 && listKindDirs('asr').length + listKindDirs('tts').length === 0) {
    throw new Error(
      `[electron-builder.config] 全量包模式但 ${CURATED} 下没有任何资产——models 子模块未 init？请先执行 git submodule update --init`,
    );
  }

  // 1. asar 通道：精选 vrm/pets/bvh 叠加进 dist/models/<kind>
  for (const kind of ['vrm', 'pets', 'bvh']) {
    if (counts[kind].length === 0) continue;
    cfg.files.push({ from: `models/精选模型/${kind}`, to: `dist/models/${kind}`, filter: ['**/*'] });
  }

  // 2. extraResources 通道：精选 asr/tts 逐目录追加（过滤器与基底条目同口径）
  for (const d of listKindDirs('asr')) {
    cfg.extraResources.push({
      from: `models/精选模型/asr/${d}`,
      to: `models/asr/${d}`,
      filter: ['*.onnx', 'tokens.txt', 'asr.json'],
    });
  }
  for (const d of listKindDirs('tts')) {
    cfg.extraResources.push({
      from: `models/精选模型/tts/${d}`,
      to: `models/tts/${d}`,
      filter: ['*.onnx', 'tokens.txt', 'lexicon.txt', '*.fst', 'espeak-ng-data/**', 'voice.json'],
    });
  }

  // 3. 产物名沿用基底 artifactName（win/nsis 与默认包同名，白名单按包名放行；
  //    目录隔离由 run-electron-builder.cjs 注入 --config.directories.output 完成）
  return cfg;
}

module.exports = process.env.TIANLAI_FULL === '1' ? buildFullConfig() : base;
