#!/usr/bin/env node
// Offline generation: filesystem + built-in PNG compression only. No package installation, subprocess or network.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createAtlas } from './render.mjs';
import { ANIMATIONS, viewerHtml } from './toolkit.mjs';
import { encodePng } from './png.mjs';

const SPECIES = ['robot', 'cat', 'owl', 'slime', 'sprout', 'flame'];
const PALETTES = {
  peach: ['#e8a080', '#ffe0a3'],
  sage: ['#98b68b', '#f5d48d'],
  ocean: ['#7cabc5', '#a7e1d3'],
  lilac: ['#b095cf', '#f3bad3'],
  ember: ['#df8661', '#ffd281'],
  ink: ['#8c94ad', '#a9d8bc']
};
const HELP = `Tianlai Pet Creator — local pixel pet generator for the Tianlai avatar (Node.js 18+)

Usage:
  node generate.mjs [--name NAME] [--species TYPE] [--palette PALETTE]
                    [--color '#RRGGBB'] [--accent '#RRGGBB'] [--seed INTEGER]
                    [--id SLUG] [--description TEXT] [--out DIRECTORY]
                    [--config LOCAL_JSON] [--force]

Species: ${SPECIES.join(', ')}
Palettes: ${Object.keys(PALETTES).join(', ')}
Defaults: name=Mochi, species=robot, palette=peach, seed=42
Output: pet.html, spritesheet.png, pet.json
Default directory: $PETS_ROOT/<id> (PETS_ROOT env var, injected by Tianlai;
pass --out explicitly when running outside the app)
Existing output files are preserved unless --force is explicitly supplied.
No network, packages, API key, or browser service is required.
`;
function fail(message) { throw new Error(message); }
function parseArguments(args) {
  const result = {};
  const flags = new Set(['help', 'force', 'list']);
  const valued = new Set(['name', 'species', 'palette', 'color', 'accent', 'seed', 'id', 'description', 'out', 'config']);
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
  let local = {};
  if (args.config) {
    if (/^[a-z]+:\/\//i.test(args.config)) fail('--config must be a local file path');
    local = JSON.parse(readFileSync(path.resolve(args.config), 'utf8').replace(/^\uFEFF/, ''));
    if (!local || typeof local !== 'object' || Array.isArray(local)) fail('Config must be a JSON object');
    const supported = new Set(['name', 'species', 'palette', 'color', 'accent', 'seed', 'id', 'description']);
    for (const key of Object.keys(local)) if (!supported.has(key)) fail(`Unknown config field: ${key}`);
  }
  const merged = { name: 'Mochi', species: 'robot', palette: 'peach', seed: 42, description: '一只在本地诞生的像素小伙伴。', ...local, ...args };
  const name = cleanText(merged.name, 'name', 80);
  const description = cleanText(merged.description, 'description', 240);
  if (!SPECIES.includes(merged.species)) fail(`Unknown species. Choose: ${SPECIES.join(', ')}`);
  if (!Object.hasOwn(PALETTES, merged.palette)) fail(`Unknown palette. Choose: ${Object.keys(PALETTES).join(', ')}`);
  const seed = Number(merged.seed);
  if (!Number.isSafeInteger(seed) || seed < 0 || seed > 4294967295) fail('seed must be an integer from 0 to 4294967295');
  const [base, detail] = PALETTES[merged.palette];
  const color = merged.color ?? base, accent = merged.accent ?? detail;
  for (const [key, value] of Object.entries({ color, accent })) if (typeof value !== 'string' || !/^#[a-f\d]{6}$/i.test(value)) fail(`${key} must be a six-digit hex color, e.g. #98b68b`);
  const fallback = 'pet-' + createHash('sha256').update(name).digest('hex').slice(0, 8);
  const id = merged.id ?? (name.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 64).replace(/-$/, '') || fallback);
  if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(id)) fail('id must contain 1–64 lowercase ASCII letters, digits or hyphens and start with a letter/digit');
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:-|$)/i.test(id)) fail('id is reserved on Windows; choose another --id');
  return { id, name, description, species: merged.species, palette: merged.palette, color: color.toLowerCase(), accent: accent.toLowerCase(), seed };
}
export { ANIMATIONS };
function main() {
  const args = parseArguments(process.argv.slice(2));
  if (args.help) { console.log(HELP); return; }
  if (args.list) { console.log(JSON.stringify({ species: SPECIES, palettes: PALETTES }, null, 2)); return; }
  const config = configFor(args);
  // Default output goes to the Tianlai user pets directory ($PETS_ROOT, injected by the app).
  // Outside the app, --out must be passed explicitly.
  const out = args.out
    ? path.resolve(args.out)
    : (process.env.PETS_ROOT ? path.resolve(process.env.PETS_ROOT, config.id) : null);
  if (!out) fail('Missing output directory: pass --out or set the PETS_ROOT environment variable');
  const names = ['pet.html', 'spritesheet.png', 'pet.json'];
  const collisions = names.filter(name => existsSync(path.join(out, name)));
  if (collisions.length && !args.force) fail(`Output already exists: ${collisions.join(', ')}. Choose another --out or explicitly use --force.`);
  const atlas = createAtlas(config);
  if (atlas.width !== 1536 || atlas.height !== 2288 || !Buffer.isBuffer(atlas.rgba) || atlas.rgba.length !== 1536*2288*4) fail('Renderer returned an invalid v2 atlas');
  const png = encodePng(atlas);
  const pet = { id: config.id, displayName: config.name, description: config.description, spriteVersionNumber: 2, spritesheetPath: 'spritesheet.png' };
  const data = { ...config, src: 'data:image/png;base64,' + png.toString('base64'), animations: ANIMATIONS, manifest: pet };
  const html = viewerHtml(data);
  mkdirSync(out, { recursive: true });
  writeFileSync(path.join(out, 'spritesheet.png'), png);
  writeFileSync(path.join(out, 'pet.json'), JSON.stringify(pet, null, 2) + '\n', 'utf8');
  writeFileSync(path.join(out, 'pet.html'), html, 'utf8');
  console.log(JSON.stringify({ ok: true, pet: config.name, species: config.species, seed: config.seed, offline: true, output: out, files: names.map(name => path.join(out, name)) }, null, 2));
}
try { main(); } catch (error) { console.error('Tianlai Pet Creator: ' + error.message); process.exitCode = 1; }
