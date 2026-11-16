#!/usr/bin/env node
// Custom pet build: assembles a v2 atlas from an agent-authored drawing module.
// Offline: filesystem + built-in PNG compression only. No packages, subprocess or network.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { encodePng } from './png.mjs';
import { ANIMATIONS, buildAtlas, makeContactSheet, CONTACT_CELLS, viewerHtml } from './toolkit.mjs';

const HELP = `Tianlai Pet Creator — custom drawing builder (Node.js 18+)

Assembles a v2 spritesheet from YOUR drawing module (the way to deliver a pet
that actually matches the user's request instead of a built-in template).

Usage:
  node build.mjs --config <pet-config.json> --draw <draw-pet.mjs>
                 [--preview <preview.png>] [--out DIRECTORY] [--force]

  --config   local JSON: { id, name, description, color, accent, seed }
  --draw     your drawing module (ESM .mjs) exporting:
             drawCharacter(canvas, palette, state, seed)   (required)
             drawProps(canvas, palette, state)             (optional)
             GRID = 1|2|4  (optional; 1 = 48×52 chunky Canvas,
                           2/4 = scaled grid drawn on a SmoothCanvas
                           for smooth sticker/jelly/glow styles)
  --preview  where to write the visual-review contact sheet
             (default: preview.png next to the config file)
  --out      output directory (default: $PETS_ROOT/<id>; PETS_ROOT is injected
             by Tianlai — pass --out explicitly when running outside the app)
  --force    overwrite the three generated files if the output already exists

Output: pet.html, spritesheet.png, pet.json (+ contact-sheet preview).
No network, packages, API key, or browser service is required.
`;
function fail(message) { throw new Error(message); }
function parseArguments(args) {
  const result = {};
  const flags = new Set(['help', 'force']);
  const valued = new Set(['config', 'draw', 'preview', 'out']);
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
  if (!args.config) fail('Missing --config (local JSON with id/name/description/color/accent/seed)');
  if (/^[a-z]+:\/\//i.test(args.config)) fail('--config must be a local file path');
  const local = JSON.parse(readFileSync(path.resolve(args.config), 'utf8').replace(/^\uFEFF/, ''));
  if (!local || typeof local !== 'object' || Array.isArray(local)) fail('Config must be a JSON object');
  const supported = new Set(['name', 'color', 'accent', 'seed', 'id', 'description']);
  for (const key of Object.keys(local)) if (!supported.has(key)) fail(`Unknown config field: ${key}. Custom pets have no species/palette — the drawing is your --draw module.`);
  const merged = { name: 'Mochi', description: '一只在本地诞生的像素小伙伴。', ...local };
  const name = cleanText(merged.name, 'name', 80);
  const description = cleanText(merged.description, 'description', 240);
  const color = merged.color ?? '#e8a080', accent = merged.accent ?? '#ffe0a3';
  for (const [key, value] of Object.entries({ color, accent })) if (typeof value !== 'string' || !/^#[a-f\d]{6}$/i.test(value)) fail(`${key} must be a six-digit hex color, e.g. #98b68b`);
  const seed = merged.seed === undefined ? 42 : Number(merged.seed);
  if (!Number.isSafeInteger(seed) || seed < 0 || seed > 4294967295) fail('seed must be an integer from 0 to 4294967295');
  const fallback = 'pet-' + createHash('sha256').update(name).digest('hex').slice(0, 8);
  const id = merged.id ?? (name.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 64).replace(/-$/, '') || fallback);
  if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(id)) fail('id must contain 1–64 lowercase ASCII letters, digits or hyphens and start with a letter/digit');
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:-|$)/i.test(id)) fail('id is reserved on Windows; choose another id');
  return { id, name, description, color: color.toLowerCase(), accent: accent.toLowerCase(), seed };
}
async function loadDrawModule(spec) {
  if (!spec) fail('Missing --draw (your drawing module with drawCharacter)');
  if (/^[a-z]+:\/\//i.test(spec) && !spec.startsWith('file:')) fail('--draw must be a local file path');
  const mod = await import(pathToFileURL(path.resolve(spec)).href);
  if (typeof mod.drawCharacter !== 'function') fail('Drawing module must export drawCharacter(canvas, palette, state, seed)');
  return {
    drawCharacter: mod.drawCharacter,
    drawProps: typeof mod.drawProps === 'function' ? mod.drawProps : null,
    scale: [1, 2, 4].includes(mod.GRID) ? mod.GRID : 1,
  };
}
async function main() {
  const args = parseArguments(process.argv.slice(2));
  if (args.help) { console.log(HELP); return; }
  const config = configFor(args);
  const hooks = await loadDrawModule(args.draw);
  const out = args.out
    ? path.resolve(args.out)
    : (process.env.PETS_ROOT ? path.resolve(process.env.PETS_ROOT, config.id) : null);
  if (!out) fail('Missing output directory: pass --out or set the PETS_ROOT environment variable');
  const names = ['pet.html', 'spritesheet.png', 'pet.json'];
  const collisions = names.filter(name => existsSync(path.join(out, name)));
  if (collisions.length && !args.force) fail(`Output already exists: ${collisions.join(', ')}. Choose another --out, another id, or explicitly use --force.`);
  const atlas = buildAtlas({ ...config, ...hooks });
  if (atlas.width !== 1536 || atlas.height !== 2288 || !Buffer.isBuffer(atlas.rgba) || atlas.rgba.length !== 1536 * 2288 * 4) fail('Atlas assembly returned an invalid v2 layout');
  const png = encodePng(atlas);
  const previewPath = path.resolve(args.preview ?? path.join(path.dirname(path.resolve(args.config)), 'preview.png'));
  const previewPng = encodePng(makeContactSheet(atlas));
  const pet = { id: config.id, displayName: config.name, description: config.description, spriteVersionNumber: 2, spritesheetPath: 'spritesheet.png' };
  const data = { ...config, src: 'data:image/png;base64,' + png.toString('base64'), animations: ANIMATIONS, manifest: pet };
  const html = viewerHtml(data);
  mkdirSync(out, { recursive: true });
  writeFileSync(path.join(out, 'spritesheet.png'), png);
  writeFileSync(path.join(out, 'pet.json'), JSON.stringify(pet, null, 2) + '\n', 'utf8');
  writeFileSync(path.join(out, 'pet.html'), html, 'utf8');
  mkdirSync(path.dirname(previewPath), { recursive: true });
  writeFileSync(previewPath, previewPng);
  console.log(JSON.stringify({
    ok: true, pet: config.name, custom: true, offline: true, output: out,
    files: names.map(name => path.join(out, name)),
    preview: previewPath,
    previewCells: CONTACT_CELLS.map(cell => cell.name),
    nextSteps: ['node validate.mjs "' + out + '"', 'visually review ' + previewPath + ' (Read the image), iterate on --draw until it matches the request'],
  }, null, 2));
}
try { await main(); } catch (error) { console.error('Tianlai Pet Creator: ' + error.message); process.exitCode = 1; }
