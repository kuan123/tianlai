#!/usr/bin/env node
// Image-based pet build: turns an uploaded character PNG into a v2 spritesheet.
// Pipeline: decode → background removal → defringe → trim → fit into the cell
// safe area → procedural whole-body motion (bob / bounce / lean / squash /
// mirror) for the 9 actions + 16 gaze directions → atlas assembly → pet bundle.
// Offline: filesystem only. No packages, subprocess or network.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { encodePng } from './png.mjs';
import { ACTIONS, COUNTS, ANIMATIONS, makeContactSheet, CONTACT_CELLS, viewerHtml } from './toolkit.mjs';
import { decodePng, removeBackground, defringe, trimAlpha, fitInto, transform, paste, softShadow, darken, touchesBorder } from './imgkit.mjs';

const CW = 192, CH = 208;      // v2 cell size
const GY = 192;                // ground line (feet anchor) inside a cell
const MAX_W = 144, MAX_H = 156; // fitted sprite safe area (rotation headroom)
const D2R = Math.PI / 180;

// Whole-body motion tables: dy = feet lift (+down), rot = degrees clockwise,
// sy = vertical stretch/squash, dark = RGB darkening fraction.
const MOTIONS = {
  'idle': [{ dy: 0 }, { dy: -3 }, { dy: -5 }, { dy: -6 }, { dy: -5 }, { dy: -3 }],
  'running-right': [
    { dy: 0, rot: 3 }, { dy: -8, rot: 2 }, { dy: -12, rot: 3 }, { dy: -4, rot: 2 },
    { dy: 0, rot: 3 }, { dy: -8, rot: 2 }, { dy: -12, rot: 3 }, { dy: -4, rot: 2 }],
  'waving': [{ dy: -2, rot: -5 }, { dy: 0 }, { dy: -2, rot: 5 }, { dy: 0 }],
  'jumping': [{ dy: 3, sy: 0.9 }, { dy: -6, sy: 1.08 }, { dy: -16, sy: 1.02 }, { dy: -8, sy: 0.98 }, { dy: 2, sy: 0.92 }],
  'failed': [
    { dy: 2, rot: 6, sy: 0.96, dark: 0.28 }, { dy: 2, rot: 7, sy: 0.96, dark: 0.29 }, { dy: 3, rot: 7, sy: 0.96, dark: 0.3 }, { dy: 3, rot: 8, sy: 0.96, dark: 0.3 },
    { dy: 4, rot: 8, sy: 0.96, dark: 0.31 }, { dy: 4, rot: 8, sy: 0.96, dark: 0.31 }, { dy: 4, rot: 8, sy: 0.96, dark: 0.32 }, { dy: 4, rot: 8, sy: 0.96, dark: 0.32 }],
  'waiting': [{ dy: 0, rot: -7 }, { dy: -4 }, { dy: 0, rot: 7 }, { dy: -4 }, { dy: 0, rot: -7 }, { dy: -4 }],
  'running': [{ dy: 0, rot: 2 }, { dy: -4, rot: 1 }, { dy: -7, rot: 2 }, { dy: -4, rot: 1 }, { dy: 0, rot: 2 }, { dy: -4, rot: 1 }],
  'review': [{ dy: 0, rot: 6 }, { dy: -3, rot: 3 }, { dy: -4, rot: -6 }, { dy: -3, rot: -3 }, { dy: 0, rot: 6 }, { dy: -3, rot: 3 }],
};
MOTIONS['running-left'] = MOTIONS['running-right'].map(m => ({ ...m, rot: -(m.rot || 0), mirror: true }));

/** Gaze direction k (0 = up, clockwise 22.5° steps) → shift + lean + stretch
 *  (up = rise on toes, down = bow the head; feet stay on the ground). */
function lookOffset(k) {
  const a = k * 22.5 * D2R;
  return { dx: Math.round(14 * Math.sin(a)), dy: Math.round(-12 * Math.cos(a)), rot: 6 * Math.sin(a), sy: 1 + 0.05 * Math.cos(a) };
}

const HELP = `Tianlai Pet Creator — image-based builder (Node.js 18+)

Turns an uploaded character PNG into an animated v2 spritesheet: the uploaded
art is cut out, fitted to the cell and animated with whole-body motion
(bob / bounce / lean / squash / mirror). Best for preserving an existing
character design, AI-generated art or a hand drawing.

Usage:
  node build-image.mjs --config <pet-config.json> [--image <character.png>]
                       [--preview <preview.png>] [--out DIRECTORY] [--force]

  --config   local JSON: { id, name, description, image?, images?, bg?,
                           tolerance?, resample?, shadow? }
               image     path to the character PNG (or pass --image)
               images    optional per-action override art, e.g.
                         { "waving": "wave.png", "failed": "sad.png" }
               bg        "auto" (default; flood from border) | "#RRGGBB" | "none"
               tolerance background color distance, 1–120 (default 40)
               resample  "bilinear" (default) | "nearest" (pixel art)
               shadow    ground shadow, default true
  --image    character PNG (overrides config.image)
  --preview  where to write the contact sheet (default: preview.png
             next to the config file)
  --out      output directory (default: $PETS_ROOT/<id>)
  --force    overwrite existing output files

The image should show ONE full-body character on a flat background (or already
transparent), not touching the image border. Convert JPEG/WebP to PNG first.
`;
function fail(message) { throw new Error(message); }
function parseArguments(args) {
  const result = {};
  const flags = new Set(['help', 'force']);
  const valued = new Set(['config', 'image', 'preview', 'out']);
  for (let i = 0; i < args.length; i++) {
    const match = /^(--[a-z]+)(?:=(.*))?$/.exec(args[i]);
    if (!match) fail(`Unexpected argument: ${args[i]}. Use --help.`);
    const key = match[1].slice(2);
    if (flags.has(key)) {
      if (match[2] !== undefined) fail(`--${key} takes no value`);
      result[key] = true;
    } else {
      if (!valued.has(key)) fail(`Unknown option: --${key}`);
      const value = match[2] ?? args[++i];
      if (value === undefined || value.startsWith('--')) fail(`Missing value for --${key}`);
      result[key] = value;
    }
  }
  return result;
}
function cleanText(value, key, maxLength) {
  if (typeof value !== 'string' || !value.trim() || value.length > maxLength || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)) fail(`Invalid ${key}; use 1–${maxLength} characters`);
  return value.trim();
}
function configFor(args) {
  if (!args.config) fail('Missing --config (local JSON with id/name/description + image settings)');
  if (/^[a-z]+:\/\//i.test(args.config)) fail('--config must be a local file path');
  const local = JSON.parse(readFileSync(path.resolve(args.config), 'utf8').replace(/^\uFEFF/, ''));
  if (!local || typeof local !== 'object' || Array.isArray(local)) fail('Config must be a JSON object');
  const supported = new Set(['name', 'description', 'id', 'image', 'images', 'bg', 'tolerance', 'resample', 'shadow']);
  for (const key of Object.keys(local)) if (!supported.has(key)) fail(`Unknown config field: ${key}. Image pets accept ${[...supported].join(', ')}.`);
  const merged = { name: 'Mochi', description: '一只从图片里走出来的桌面小伙伴。', ...local };
  const name = cleanText(merged.name, 'name', 80);
  const description = cleanText(merged.description, 'description', 240);
  const bg = merged.bg ?? 'auto';
  if (typeof bg !== 'string' || !['auto', 'none'].includes(bg) && !/^#[0-9a-f]{6}$/i.test(bg)) fail('bg must be "auto", "none" or "#RRGGBB"');
  const tolerance = merged.tolerance === undefined ? 40 : Number(merged.tolerance);
  if (!Number.isInteger(tolerance) || tolerance < 1 || tolerance > 120) fail('tolerance must be an integer from 1 to 120');
  const resample = merged.resample ?? 'bilinear';
  if (!['bilinear', 'nearest'].includes(resample)) fail('resample must be "bilinear" or "nearest"');
  if (merged.shadow !== undefined && typeof merged.shadow !== 'boolean') fail('shadow must be a boolean');
  const image = args.image ?? merged.image;
  if (!image || typeof image !== 'string') fail('Missing character image: set "image" in the config or pass --image');
  if (/^[a-z]+:\/\//i.test(image)) fail('The image must be a local PNG file path');
  const images = merged.images ?? {};
  if (typeof images !== 'object' || Array.isArray(images)) fail('images must be an object like { "waving": "wave.png" }');
  for (const [key, value] of Object.entries(images)) {
    if (!ACTIONS.includes(key)) fail(`Unknown action in images: ${key}. Valid actions: ${ACTIONS.join(', ')}`);
    if (typeof value !== 'string' || !value.trim()) fail(`images.${key} must be a file path`);
  }
  const fallback = 'pet-' + createHash('sha256').update(name).digest('hex').slice(0, 8);
  const id = merged.id ?? (name.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 64).replace(/-$/, '') || fallback);
  if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(id)) fail('id must contain 1–64 lowercase ASCII letters, digits or hyphens and start with a letter/digit');
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:-|$)/i.test(id)) fail('id is reserved on Windows; choose another id');
  return { id, name, description, bg: bg.toLowerCase(), tolerance, resample, shadow: merged.shadow ?? true, image, images };
}
/** Load one character image through the cutout pipeline. */
function loadSprite(file, config, baseDir) {
  const resolved = path.resolve(baseDir, file);
  const source = decodePng(readFileSync(resolved));
  const { removed, mode, seeds } = removeBackground(source, { bg: config.bg, tolerance: config.tolerance });
  if (mode === 'keyed' || mode === 'auto') defringe(source, seeds, config.tolerance);
  const total = source.width * source.height;
  const pct = Math.round(removed / total * 100);
  if (mode !== 'none' && mode !== 'already-transparent') {
    if (pct > 92) fail(`Background removal cleared ${pct}% of ${file} — the tolerance is too high or the subject matches the background`);
    if (pct < 1) fail(`Background removal cleared nothing from ${file} — the background is not flat. Set "bg": "#RRGGBB" to key an exact color, or pre-cut the image to transparency`);
  }
  const trimmed = trimAlpha(source);
  const fitted = fitInto(trimmed, MAX_W, MAX_H, config.resample);
  return { file: resolved, source: { width: source.width, height: source.height }, cutout: { mode, removedPercent: pct }, fitted };
}
/** Compose one 192×208 cell: ground shadow + motion-transformed sprite. */
function composeCell(fitted, motion, look = null, withShadow = true) {
  const cell = { width: CW, height: CH, rgba: Buffer.alloc(CW * CH * 4) };
  const dx = look ? look.dx : 0;
  const dy = (look ? look.dy : 0) + (motion?.dy ?? 0);
  if (withShadow) {
    const lift = Math.min(1, Math.max(0, -dy / 16));
    const rx = Math.max(10, fitted.width * 0.42 * (1 - 0.35 * lift));
    softShadow(cell, CW / 2, GY + 4, rx, 5, Math.round(56 * (1 - 0.45 * lift)));
  }
  const rot = (motion?.rot ?? 0) + (look?.rot ?? 0);
  const sy = (motion?.sy ?? 1) * (look?.sy ?? 1);
  let art = fitted, pivotX = art.width / 2, pivotY = art.height - 2;
  if (rot || sy !== 1 || motion?.mirror) {
    art = transform(fitted, { mirror: !!motion?.mirror, sy, rotDeg: rot });
    pivotX = art.pivot[0]; pivotY = art.pivot[1];
  } else if (motion?.dark) {
    art = { width: fitted.width, height: fitted.height, rgba: Buffer.from(fitted.rgba) };
  }
  if (motion?.dark) darken(art, motion.dark);
  paste(cell, art, Math.round(CW / 2 + dx - pivotX), Math.round(GY + dy - pivotY));
  return cell;
}
function main() {
  const args = parseArguments(process.argv.slice(2));
  if (args.help) { console.log(HELP); return; }
  const config = configFor(args);
  const baseDir = path.dirname(path.resolve(args.config));
  const loaded = loadSprite(config.image, config, baseDir);
  const overrides = {};
  for (const [action, file] of Object.entries(config.images)) {
    overrides[action] = loadSprite(file, config, baseDir).fitted;
  }
  const out = args.out
    ? path.resolve(args.out)
    : (process.env.PETS_ROOT ? path.resolve(process.env.PETS_ROOT, config.id) : null);
  if (!out) fail('Missing output directory: pass --out or set the PETS_ROOT environment variable');
  const names = ['pet.html', 'spritesheet.png', 'pet.json'];
  const collisions = names.filter(name => existsSync(path.join(out, name)));
  if (collisions.length && !args.force) fail(`Output already exists: ${collisions.join(', ')}. Choose another --out, another id, or explicitly use --force.`);
  const atlas = { width: 1536, height: 2288, rgba: Buffer.alloc(1536 * 2288 * 4) };
  for (let row = 0; row < 11; row++) {
    const count = row < 9 ? COUNTS[row] : 8;
    for (let col = 0; col < count; col++) {
      const cell = row < 9
        ? composeCell(overrides[ACTIONS[row]] ?? loaded.fitted, MOTIONS[ACTIONS[row]][col], null, config.shadow)
        : composeCell(loaded.fitted, null, lookOffset((row - 9) * 8 + col), config.shadow);
      if (touchesBorder(cell.rgba, CW, CH)) fail(`Composed frame touches the cell edge (row ${row}, column ${col}) — the source art is too wide/tall; crop it closer or reduce the subject size`);
      for (let y = 0; y < CH; y++) {
        cell.rgba.copy(atlas.rgba, (((row * 208 + y) * atlas.width) + col * 192) * 4, y * 192 * 4, (y * 192 + 192) * 4);
      }
    }
  }
  const png = encodePng(atlas);
  const previewPath = path.resolve(args.preview ?? path.join(baseDir, 'preview.png'));
  const previewPng = encodePng(makeContactSheet(atlas));
  const pet = { id: config.id, displayName: config.name, description: config.description, spriteVersionNumber: 2, spritesheetPath: 'spritesheet.png' };
  const html = viewerHtml({ id: config.id, name: config.name, description: config.description, src: 'data:image/png;base64,' + png.toString('base64'), animations: ANIMATIONS, manifest: pet });
  mkdirSync(out, { recursive: true });
  writeFileSync(path.join(out, 'spritesheet.png'), png);
  writeFileSync(path.join(out, 'pet.json'), JSON.stringify(pet, null, 2) + '\n', 'utf8');
  writeFileSync(path.join(out, 'pet.html'), html, 'utf8');
  mkdirSync(path.dirname(previewPath), { recursive: true });
  writeFileSync(previewPath, previewPng);
  console.log(JSON.stringify({
    ok: true, pet: config.name, mode: 'image', offline: true, output: out,
    source: loaded.source, cutout: loaded.cutout,
    fitted: { width: loaded.fitted.width, height: loaded.fitted.height },
    actionOverrides: Object.keys(overrides),
    files: names.map(name => path.join(out, name)),
    preview: previewPath,
    previewCells: CONTACT_CELLS.map(cell => cell.name),
    nextSteps: ['node validate.mjs "' + out + '"', 'visually review ' + previewPath + ' (Read the image); refine the source art or bg/tolerance settings if the cutout is rough'],
  }, null, 2));
}
try { main(); } catch (error) { console.error('Tianlai Pet Creator: ' + error.message); process.exitCode = 1; }
