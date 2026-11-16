#!/usr/bin/env node
// VRM 模型静态缩略图生成脚本（测试工具）：
//   node scripts/capture-vrm-thumbs.mjs [--force]
//
// 「形象」展示页的 VRM 缩略图来源。模型 GLB 内大多没有 meta 缩略图，
// 本脚本用 Electron 拉起每个模型实际渲染一帧，全身正装照存为静态 PNG：
//   public/models/vrm/<模型id>/thumb.png  （256×256，随仓库提交）
//
// 流程（node 直跑，自动以 Electron 重启本文件）：
//   1. esbuild 把极小渲染页打进单文件（three/GLTFLoader/three-vrm 全用
//      src/renderer/avatar/vendor/ 拷贝，别名与 vite.config.ts 同口径）；
//   2. 本地 http 服务托管渲染页 + public/models/vrm/ 模型文件；
//   3. Electron 隐藏窗口加载渲染页，逐模型 executeJavaScript 调
//      window.__capture(url)：Box3 全身取景 + VRMRenderer 同款灯光/
//      手臂自然下垂姿势，render 一帧 toDataURL；
//   4. 主进程解码 base64 写 PNG，逐个打印结果，失败以非 0 退出码结束。
//
// 渲染口径与 src/renderer/avatar/renderers/VRMRenderer.ts 对齐：
//   FOV 35；Hemi(0xffffff,0x444444,1.0)@(0,1,0) + Dir(0xffffff,0.8)@(1,1.5,1)；
//   rotateVRM0 → 面向 +Z；rigSign = metaVersion 以 "0" 开头 ? 1 : -1；
//   leftUpperArm.rotation.z = 1.3k / rightUpperArm.rotation.z = -1.3k；
//   leftLowerArm.rotation.y = -0.2 / rightLowerArm.rotation.y = 0.2。

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');
// --models-dir <path>：指定扫描根（默认 public/models/vrm；导入工具指向 models/其他模型/vrm）
const modelsDirArgIdx = process.argv.indexOf('--models-dir');
const modelsDirArg = modelsDirArgIdx >= 0 ? process.argv[modelsDirArgIdx + 1] : undefined;
const MODELS_DIR = path.resolve(repoRoot, modelsDirArg || path.join('public', 'models', 'vrm'));
const VENDOR = path.join(repoRoot, 'src', 'renderer', 'avatar', 'vendor');
const SHOT_SIZE = 256;
const CAMERA_FOV = 35;
const FIT_MARGIN = 1.12;
const force = process.argv.includes('--force');

// ---------- 普通 node 进程：拉起 Electron 重跑本文件（Electron 40 支持 ESM 主进程） ----------
if (!process.versions.electron) {
  const electronBin = require('electron'); // npm electron 包导出二进制路径
  const child = spawn(electronBin, [__filename, ...process.argv.slice(2)], {
    stdio: 'inherit',
    env: process.env,
  });
  child.on('exit', (code) => process.exit(code ?? 1));
} else {
  runElectronMain().catch((err) => {
    console.error('[capture-vrm-thumbs] fatal:', err);
    process.exit(1);
  });
}

async function runElectronMain() {
  const { app, BrowserWindow } = await import('electron');
  // 目录化扫描（与 avatarService.readVrmDir 同口径）：一模型一目录，
  // vrm.json 的 file 字段优先，缺省取目录内第一个 .vrm；无 .vrm 的目录跳过。
  const models = fs.existsSync(MODELS_DIR)
    ? fs.readdirSync(MODELS_DIR, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => {
          const dir = path.join(MODELS_DIR, e.name);
          let file = '';
          try {
            const meta = JSON.parse(fs.readFileSync(path.join(dir, 'vrm.json'), 'utf8'));
            if (meta && typeof meta.file === 'string' && meta.file.toLowerCase().endsWith('.vrm')) {
              file = meta.file;
            }
          } catch { /* 无/坏 vrm.json：宽松收编，找目录内 .vrm */ }
          if (!file) {
            file = fs.readdirSync(dir).find((f) => f.toLowerCase().endsWith('.vrm')) ?? '';
          }
          return file ? { id: e.name, dir, file } : null;
        })
        .filter(Boolean)
    : [];
  if (models.length === 0) {
    console.error(`[capture-vrm-thumbs] no model dirs (with .vrm inside) under ${MODELS_DIR}`);
    app.exit(1);
    return;
  }

  // 渲染页 bundle（esbuild 随 vite 安装，node_modules 可直接解析）
  const esbuild = await import('esbuild');
  const entryJs = buildPageEntry();
  const built = await esbuild.build({
    stdin: { contents: entryJs, resolveDir: repoRoot, loader: 'js' },
    bundle: true,
    format: 'iife',
    platform: 'browser',
    write: false,
    logLevel: 'silent',
    alias: {
      three: path.join(VENDOR, 'three.module.js'),
      '@pixiv/three-vrm': path.join(VENDOR, 'three-vrm.module.min.js'),
    },
  });
  const bundleJs = built.outputFiles.map((f) => f.text).join('\n');

  const CAPTURE_HTML = '<!doctype html><html><head><meta charset="utf-8">'
    + `<title>thumb</title></head><body style="margin:0">`
    + '<script src="/capture.js"></script></body></html>';

  // 本地静态服务：/capture.html、/capture.js、/model/<文件名>（中文文件名 encode）
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    try {
      if (url.pathname === '/capture.html') {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end(CAPTURE_HTML);
      } else if (url.pathname === '/capture.js') {
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        res.end(bundleJs);
      } else if (url.pathname.startsWith('/model/')) {
        const name = decodeURIComponent(url.pathname.slice('/model/'.length));
        const file = path.join(MODELS_DIR, name);
        if (!file.startsWith(MODELS_DIR) || !fs.existsSync(file)) {
          res.statusCode = 404;
          res.end('not found');
          return;
        }
        res.setHeader('Content-Type', 'application/octet-stream');
        fs.createReadStream(file).pipe(res);
      } else {
        res.statusCode = 404;
        res.end('not found');
      }
    } catch (err) {
      res.statusCode = 500;
      res.end(String(err));
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  await app.whenReady();
  const win = new BrowserWindow({
    show: false,
    width: SHOT_SIZE,
    height: SHOT_SIZE,
    useContentSize: true,
    webPreferences: {
      // 本地一次性脚本页：无外部内容，关沙箱简化渲染（保留 GPU/WebGL）
      sandbox: false,
      nodeIntegration: false,
      contextIsolation: true,
    },
  });
  await win.loadURL(`http://127.0.0.1:${port}/capture.html`);

  let ok = 0;
  let fail = 0;
  for (const m of models) {
    const outPath = path.join(m.dir, 'thumb.png');
    if (!force && fs.existsSync(outPath)) {
      console.log(`skip (exists): ${path.relative(repoRoot, outPath)}`);
      ok += 1;
      continue;
    }
    const url = `http://127.0.0.1:${port}/model/${encodeURIComponent(`${m.id}/${m.file}`)}`;
    try {
      const dataUrl = await win.webContents.executeJavaScript(
        `window.__capture(${JSON.stringify(url)})`,
        true,
      );
      if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/png;base64,')) {
        throw new Error('capture returned no png dataURL');
      }
      fs.writeFileSync(outPath, Buffer.from(dataUrl.split(',')[1], 'base64'));
      console.log(`saved: ${path.relative(repoRoot, outPath)} (${m.id}/${m.file})`);
      ok += 1;
    } catch (err) {
      console.error(`FAILED: ${m.id}/${m.file} -> ${err?.message ?? err}`);
      fail += 1;
    }
  }

  console.log(`done: ${ok} ok / ${fail} failed / ${models.length} total`);
  server.close();
  win.destroy();
  app.exit(fail > 0 ? 1 : 0);
}

// ---------- 渲染页源码（esbuild 打包，常量注入） ----------
function buildPageEntry() {
  const gltfLoaderPath = JSON.stringify(path.join(VENDOR, 'GLTFLoader.js'));
  return `
import * as THREE from 'three';
import { GLTFLoader } from ${gltfLoaderPath};
import { VRMLoaderPlugin, VRMUtils } from '@pixiv/three-vrm';

const SHOT_SIZE = ${SHOT_SIZE};
const CAMERA_FOV = ${CAMERA_FOV};
const FIT_MARGIN = ${FIT_MARGIN};

const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(1);
renderer.setClearColor(0x000000, 0);
renderer.setSize(SHOT_SIZE, SHOT_SIZE, false);
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const hemi = new THREE.HemisphereLight(0xffffff, 0x444444, 1.0);
hemi.position.set(0, 1, 0);
scene.add(hemi);
const dir = new THREE.DirectionalLight(0xffffff, 0.8);
dir.position.set(1, 1.5, 1);
scene.add(dir);
const camera = new THREE.PerspectiveCamera(CAMERA_FOV, 1, 0.1, 20);

// 渲染并返回 PNG dataURL；失败抛错（主进程按模型记失败）
window.__capture = async function (url) {
  const loader = new GLTFLoader();
  loader.register((parser) => new VRMLoaderPlugin(parser));
  const gltf = await loader.loadAsync(url);
  const vrm = gltf.userData && gltf.userData.vrm;
  if (!vrm) throw new Error('not a valid VRM model');
  try {
    VRMUtils.rotateVRM0(vrm); // VRM0 原生 -Z 转到 +Z 面向镜头
    const metaVer = String((vrm.meta && vrm.meta.metaVersion) || '');
    const rigSign = metaVer.startsWith('0') ? 1 : -1;
    const humanoid = vrm.humanoid;
    if (humanoid) {
      const k = rigSign;
      const lua = humanoid.getNormalizedBoneNode('leftUpperArm');
      const rua = humanoid.getNormalizedBoneNode('rightUpperArm');
      if (lua) lua.rotation.z = 1.3 * k;
      if (rua) rua.rotation.z = -1.3 * k;
      const lla = humanoid.getNormalizedBoneNode('leftLowerArm');
      const rla = humanoid.getNormalizedBoneNode('rightLowerArm');
      if (lla) lla.rotation.y = -0.2;
      if (rla) rla.rotation.y = 0.2;
    }
    const box = new THREE.Box3().setFromObject(vrm.scene);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    vrm.scene.position.x -= center.x; // 水平居中（与 VRMRenderer.loadModel 一致）
    vrm.update(0); // 应用 normalized 骨骼姿势
    scene.add(vrm.scene);
    const halfMax = Math.max(size.x, size.y) / 2;
    const dist = (halfMax / Math.tan(((CAMERA_FOV / 2) * Math.PI) / 180)) * FIT_MARGIN;
    camera.position.set(0, center.y, dist);
    camera.lookAt(0, center.y, 0);
    camera.updateProjectionMatrix();
    renderer.render(scene, camera);
    return renderer.domElement.toDataURL('image/png');
  } finally {
    scene.remove(vrm.scene);
    VRMUtils.deepDispose(vrm.scene);
  }
};
`;
}
