/**
 * Generate all platform icons from public/logo.png (2048x2048).
 *
 * logo.png 是「图形 + 天籁文字」整版设计（图形约占上部 8%~63%、文字在 68%~78%），
 * 整版直缩到小尺寸会文字糊成一团、图形占比又小——先自动裁出上半部分的图形
 * 区域（非背景像素 bounding box），等比放入白底正方形
 * 画布（留边距），再从这张「图标正方形」生成各平台尺寸。
 *
 * 缩放管线：sharp(lanczos3)。小尺寸(<64px)先 4x lanczos 中间图再收尾 + 轻锐化，
 * 替代 GDI+ 一次性 bicubic（2048 直缩会糊化细节、带振铃光晕）。
 *
 * Outputs:
 *   build/icons/win/icon.ico   — Windows .ico (16/24/32/48/64/128/256)
 *   build/icons/mac/icon.icns  — macOS .icns (16/32/64/128/256/512/1024)
 *   build/icons/png/           — Linux PNGs (16/32/48/64/128/256/512/1024)
 *   resources/tray/tray-icon.ico     — Windows tray icon (16/20/24/32，覆盖 125%/150% DPI)
 *   resources/tray/tray-icon.png     — Linux tray icon
 *   resources/tray/tray-icon-mac.png — macOS tray icon
 *   resources/tray/tray-icon-mac@2x.png — macOS tray icon @2x
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const sharp = require('sharp');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const SOURCE = path.join(PROJECT_ROOT, 'public', 'logo.png');
const TMP_DIR = path.join(os.tmpdir(), 'tianlai-icons-' + Date.now());

const ICO_SIZES = [256, 128, 64, 48, 32, 24, 16];
const PNG_SIZES = [1024, 512, 256, 128, 64, 48, 32, 24, 16];
const ICNS_SIZES = [1024, 512, 256, 128, 64, 32, 16];
const TRAY_SIZE = 16;
const TRAY_SIZE_2X = 32;
// 托盘 16(100%)/20(125%)/24(150%)/32(200%)——缺档时 Windows 就近拉伸导致发糊
const TRAY_ICO_SIZES = [32, 24, 20, 16];
const TRAY_MAC_SIZE = 16;
const TRAY_MAC_SIZE_2X = 32;

const SQUARE_CANVAS = 2048;   // 图标正方形边长
const CONTENT_RATIO = 0.92;   // 图形在正方形内的占比（四周留 4% 白边）

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

/** 在图像上半部（y < 65%）扫描非背景像素（近白/全透明为背景），得到图形区域 bounding box */
async function findGraphicBox() {
  const { data, info } = await sharp(SOURCE).raw().toBuffer({ resolveWithObject: true });
  const { width, height, channels } = info;
  const yLimit = Math.floor(height * 0.65);
  let minX = width, minY = yLimit, maxX = 0, maxY = 0;
  for (let y = 0; y < yLimit; y += 4) {
    for (let x = 0; x < width; x += 8) {
      const idx = (y * width + x) * channels;
      if (channels === 4 && data[idx + 3] === 0) continue;
      const r = data[idx], g = data[idx + 1], b = data[idx + 2];
      if (r > 240 && g > 240 && b > 240) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  // 采样步长补偿：+8/+4 覆盖最后一个采样像素的右/下边缘
  const left = Math.max(0, Math.min(minX, width - 8));
  const top = Math.max(0, Math.min(minY, yLimit - 4));
  return { left, top, width: Math.min(width - left, maxX - minX + 8), height: Math.min(yLimit - top, maxY - minY + 4) };
}

/** 裁出图形 → 等比放入白底正方形，得到「图标正方形」源图（后续所有尺寸从它出发） */
async function buildSquareSource() {
  const box = await findGraphicBox();
  console.log(`  graphic box: ${box.width}x${box.height} @ (${box.left}, ${box.top})`);

  const boxSize = Math.floor(SQUARE_CANVAS * CONTENT_RATIO);
  const scale = Math.min(boxSize / box.width, boxSize / box.height);
  const scaledW = Math.round(box.width * scale);
  const scaledH = Math.round(box.height * scale);
  const graphic = await sharp(SOURCE)
    .extract(box)
    .resize(scaledW, scaledH, { kernel: 'lanczos3' })
    .png({ compressionLevel: 9 })
    .toBuffer();

  const squarePath = path.join(TMP_DIR, 'square.png');
  await sharp({
    create: { width: SQUARE_CANVAS, height: SQUARE_CANVAS, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 1 } },
  })
    .composite([{ input: graphic, left: Math.round((SQUARE_CANVAS - scaledW) / 2), top: Math.round((SQUARE_CANVAS - scaledH) / 2) }])
    .png({ compressionLevel: 9 })
    .toFile(squarePath);
  return squarePath;
}

async function resizeWithSharp(srcPath, dstPath, size) {
  let input = srcPath;
  if (size < 64) {
    // 小图标：先 4x lanczos 中间图（超采样），再收尾缩小，边缘更干净
    // 中间文件名带目标名前缀，避免并发目标（如 tray ico/png 同尺寸）互相覆盖
    const mid = path.join(TMP_DIR, `mid_${path.basename(dstPath, '.png')}_${size}.png`);
    await sharp(srcPath)
      .resize(size * 4, size * 4, { kernel: 'lanczos3' })
      .png({ compressionLevel: 9 })
      .toFile(mid);
    input = mid;
  }
  let img = sharp(input).resize(size, size, { kernel: 'lanczos3' });
  if (size <= 256) {
    // 缩小后的轻锐化，补偿视觉发糊（256 层实测 bicubic 直缩有明显糊化）
    img = img.sharpen({ sigma: size < 64 ? 0.5 : 0.6 });
  }
  await img.png({ compressionLevel: 9 }).toFile(dstPath);
}

/** 打包后自检：重读 .ico 断言每个条目 offset 递增且 PNG 实际尺寸==声明尺寸。
 *  防 offset 累积类 bug（曾全条目指向同一 16px PNG，Windows 拉伸到 256px 显示成糊）——
 *  ico 结构损坏肉眼看不出来，必须字节级断言。 */
function verifyIcoFile(outPath) {
  const buf = fs.readFileSync(outPath);
  const count = buf.readUInt16LE(4);
  let prevOff = -1;
  for (let i = 0; i < count; i++) {
    const off = 6 + i * 16;
    const declared = buf.readUInt8(off) || 256;
    const dataOff = buf.readUInt32LE(off + 12);
    const dataSize = buf.readUInt32LE(off + 8);
    const d = buf.slice(dataOff, dataOff + dataSize);
    const realW = d.readUInt32BE(16);
    const realH = d.readUInt32BE(20);
    if (dataOff <= prevOff || realW !== declared || realH !== declared) {
      throw new Error(`verifyIcoFile ${outPath} entry${i}: declared=${declared} real=${realW}x${realH} offset=${dataOff} (offset 未递增或尺寸不符)`);
    }
    prevOff = dataOff;
  }
}

async function buildICO(squarePath) {
  const outDir = path.join(PROJECT_ROOT, 'build', 'icons', 'win');
  const outPath = path.join(outDir, 'icon.ico');
  ensureDir(outDir);

  const pngBuffers = await Promise.all(ICO_SIZES.map(async s => {
    const p = path.join(TMP_DIR, `icon_${s}.png`);
    await resizeWithSharp(squarePath, p, s);
    return { size: s, data: fs.readFileSync(p) };
  }));

  const count = pngBuffers.length;
  const headerSize = 6;
  const entrySize = 16;
  const dataOffset0 = headerSize + entrySize * count;

  let currentOffset = dataOffset0;
  const entries = pngBuffers.map(({ size, data }) => ({
    width: size >= 256 ? 0 : size,
    height: size >= 256 ? 0 : size,
    dataSize: data.length,
    offset: currentOffset,
    data,
  })).map(e => { currentOffset += e.data.length; return e; });

  const totalSize = currentOffset;
  const ico = Buffer.alloc(totalSize);

  ico.writeUInt16LE(0, 0);
  ico.writeUInt16LE(1, 2);
  ico.writeUInt16LE(count, 4);

  entries.forEach((e, i) => {
    const off = headerSize + i * entrySize;
    ico.writeUInt8(e.width, off);
    ico.writeUInt8(e.height, off + 1);
    ico.writeUInt8(0, off + 2);
    ico.writeUInt8(0, off + 3);
    ico.writeUInt16LE(1, off + 4);
    ico.writeUInt16LE(32, off + 6);
    ico.writeUInt32LE(e.dataSize, off + 8);
    ico.writeUInt32LE(e.offset, off + 12);
  });

  entries.forEach(e => e.data.copy(ico, e.offset));
  fs.writeFileSync(outPath, ico);
  verifyIcoFile(outPath);
  console.log(`  win/icon.ico (${ICO_SIZES.join(', ')}px) — ${ico.length} bytes`);
}

const ICNS_TYPE_MAP = {
  1024: 'ic10',
  512: 'ic09',
  256: 'ic08',
  128: 'ic07',
  64: 'ic12',
  32: 'ic11',
  16: 'icp4',
};

async function buildICNS(squarePath) {
  const outDir = path.join(PROJECT_ROOT, 'build', 'icons', 'mac');
  const outPath = path.join(outDir, 'icon.icns');
  ensureDir(outDir);

  const entries = await Promise.all(ICNS_SIZES.map(async s => {
    const p = path.join(TMP_DIR, `icns_${s}.png`);
    await resizeWithSharp(squarePath, p, s);
    const type = ICNS_TYPE_MAP[s];
    const data = fs.readFileSync(p);
    return { type, data };
  }));

  const headerSize = 8;
  let totalSize = headerSize;
  entries.forEach(e => { totalSize += 8 + e.data.length; });

  const buf = Buffer.alloc(totalSize);
  buf.write('icns', 0, 'ascii');
  buf.writeUInt32BE(totalSize, 4);

  let offset = headerSize;
  entries.forEach(e => {
    const entrySize = 8 + e.data.length;
    buf.write(e.type, offset, 'ascii');
    buf.writeUInt32BE(entrySize, offset + 4);
    e.data.copy(buf, offset + 8);
    offset += entrySize;
  });

  fs.writeFileSync(outPath, buf);
  console.log(`  mac/icon.icns (${ICNS_SIZES.join(', ')}px) — ${buf.length} bytes`);
}

async function buildPNGs(squarePath) {
  const outDir = path.join(PROJECT_ROOT, 'build', 'icons', 'png');
  ensureDir(outDir);

  for (const s of PNG_SIZES) {
    const p = path.join(outDir, `${s}x${s}.png`);
    await resizeWithSharp(squarePath, p, s);
    console.log(`  png/${s}x${s}.png`);
  }
}

async function buildTrayIcons(squarePath) {
  const trayDir = path.join(PROJECT_ROOT, 'resources', 'tray');
  ensureDir(trayDir);

  // Windows: .ico with 16/20/24/32
  const winOutPath = path.join(trayDir, 'tray-icon.ico');
  const pngBuffers = await Promise.all(TRAY_ICO_SIZES.map(async s => {
    const p = path.join(TMP_DIR, `tray_win_${s}.png`);
    await resizeWithSharp(squarePath, p, s);
    return { size: s, data: fs.readFileSync(p) };
  }));

  const count = pngBuffers.length;
  const headerSize = 6;
  const entrySize = 16;
  let offset = headerSize + entrySize * count;

  const ico = Buffer.alloc(offset + pngBuffers.reduce((a, e) => a + e.data.length, 0));
  ico.writeUInt16LE(0, 0);
  ico.writeUInt16LE(1, 2);
  ico.writeUInt16LE(count, 4);

  pngBuffers.forEach((e, i) => {
    const off = headerSize + i * entrySize;
    ico.writeUInt8(e.size >= 256 ? 0 : e.size, off);
    ico.writeUInt8(e.size >= 256 ? 0 : e.size, off + 1);
    ico.writeUInt8(0, off + 2);
    ico.writeUInt8(0, off + 3);
    ico.writeUInt16LE(1, off + 4);
    ico.writeUInt16LE(32, off + 6);
    ico.writeUInt32LE(e.data.length, off + 8);
    ico.writeUInt32LE(offset, off + 12);
    e.data.copy(ico, offset);
    offset += e.data.length;
  });

  fs.writeFileSync(winOutPath, ico);
  verifyIcoFile(winOutPath);
  console.log(`  tray/tray-icon.ico (${TRAY_ICO_SIZES.join(', ')}px) — ${ico.length} bytes`);

  // Linux: 16px PNG
  const linuxOutPath = path.join(trayDir, 'tray-icon.png');
  await resizeWithSharp(squarePath, linuxOutPath, TRAY_SIZE);
  console.log(`  tray/tray-icon.png (${TRAY_SIZE}px)`);

  // macOS: 16px and 32px(@2x) PNG
  const macOutPath = path.join(trayDir, 'tray-icon-mac.png');
  await resizeWithSharp(squarePath, macOutPath, TRAY_MAC_SIZE);
  console.log(`  tray/tray-icon-mac.png (${TRAY_MAC_SIZE}px)`);

  const mac2xOutPath = path.join(trayDir, 'tray-icon-mac@2x.png');
  await resizeWithSharp(squarePath, mac2xOutPath, TRAY_MAC_SIZE_2X);
  console.log(`  tray/tray-icon-mac@2x.png (${TRAY_MAC_SIZE_2X}px)`);
}

async function main() {
  if (!fs.existsSync(SOURCE)) {
    console.error(`Source logo not found: ${SOURCE}`);
    process.exit(1);
  }

  ensureDir(TMP_DIR);
  console.log('Generating icons from', SOURCE);
  console.log('');

  console.log('[0] graphic-crop square source');
  const squarePath = await buildSquareSource();

  console.log('\n[1/4] Windows .ico');
  await buildICO(squarePath);

  console.log('\n[2/4] macOS .icns');
  await buildICNS(squarePath);

  console.log('\n[3/4] Linux PNGs');
  await buildPNGs(squarePath);

  console.log('\n[4/4] Tray icons');
  await buildTrayIcons(squarePath);

  console.log('\nDone. Cleaning up...');
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
  console.log('All icons generated successfully.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
