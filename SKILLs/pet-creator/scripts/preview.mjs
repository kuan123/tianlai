#!/usr/bin/env node
// Contact sheet for visual self-review: crops representative frames from a
// generated v2 spritesheet onto a checkerboard background so the whole pet
// (9 actions + 4 gaze directions) can be judged in one image.
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { encodePng, decodeGeneratedPng } from './png.mjs';
import { makeContactSheet, CONTACT_CELLS } from './toolkit.mjs';

function main() {
  const args = process.argv.slice(2);
  const usage = () => {
    console.log('Usage: node preview.mjs <spritesheet.png> [--out <preview.png>]');
    console.log('Default output: preview.png next to the spritesheet.');
    console.log('Cells: ' + CONTACT_CELLS.map(c => c.name).join(', '));
  };
  if (args.includes('--help') || args.length === 0) { usage(); return; }
  const positional = [];
  let outArg = null;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--out') {
      outArg = args[++i];
      if (!outArg || outArg.startsWith('--')) throw new Error('Missing value for --out');
    } else if (args[i].startsWith('--')) {
      throw new Error(`Unknown option: ${args[i]}`);
    } else {
      positional.push(args[i]);
    }
  }
  if (positional.length !== 1) { usage(); throw new Error('Exactly one spritesheet.png path is required'); }
  const sheet = path.resolve(positional[0]);
  const out = path.resolve(outArg ?? path.join(path.dirname(sheet), 'preview.png'));
  const atlas = decodeGeneratedPng(readFileSync(sheet));
  const png = encodePng(makeContactSheet(atlas));
  writeFileSync(out, png);
  console.log(JSON.stringify({ ok: true, output: out, cells: CONTACT_CELLS.map(c => c.name) }, null, 2));
}
try { main(); } catch (error) { console.error('Pet preview: ' + error.message); process.exitCode = 1; }
