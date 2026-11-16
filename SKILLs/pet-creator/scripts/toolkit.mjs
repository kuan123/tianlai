/* Pet drawing toolkit — shared infrastructure for original pixel pets.
   Everything a custom drawing module needs: a 48×52 logical canvas rasterized
   ×4 into 192×208 atlas cells, palette derivation, the 9-action + 16-gaze
   state machine, mask stamping with automatic outline/shading, atlas assembly
   and the visual-review contact sheet. Node.js built-ins only. */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

export const W = 48;
export const H = 52;
export const SCALE = 4;
export const OUTLINE = [46, 44, 59, 255];
export const CREAM = [255, 246, 217, 255];
export const WHITE = [255, 255, 245, 255];
export const CHEEK = [246, 146, 165, 255];
export const INK = [255, 255, 255, 255];

/** Atlas row order for the 9 actions; row i has COUNTS[i] frames. */
export const ACTIONS = ['idle', 'running-right', 'running-left', 'waving', 'jumping', 'failed', 'waiting', 'running', 'review'];
export const COUNTS = [6, 8, 8, 4, 5, 8, 6, 6, 6];

/** Per-frame durations (ms) shipped in pet.html; rows match ACTIONS. */
export const ANIMATIONS = {
  idle: { row: 0, durations: [1680, 660, 660, 840, 840, 1920] },
  'running-right': { row: 1, durations: [120, 120, 120, 120, 120, 120, 120, 220] },
  'running-left': { row: 2, durations: [120, 120, 120, 120, 120, 120, 120, 220] },
  waving: { row: 3, durations: [140, 140, 140, 280] },
  jumping: { row: 4, durations: [140, 140, 140, 140, 280] },
  failed: { row: 5, durations: [140, 140, 140, 140, 140, 140, 140, 240] },
  waiting: { row: 6, durations: [150, 150, 150, 150, 150, 260] },
  running: { row: 7, durations: [120, 120, 120, 120, 120, 220] },
  review: { row: 8, durations: [150, 150, 150, 150, 150, 280] },
};

// Rasterization is deliberately aliased: every source pixel becomes a 4×4 square.
export class Canvas {
  constructor(w = W, h = H) { this.w = w; this.h = h; this.rgba = Buffer.alloc(w * h * 4); }
  pixel(x, y, fill) {
    x = Math.round(x); y = Math.round(y);
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    const at = (y * this.w + x) * 4;
    for (let c = 0; c < 4; c++) this.rgba[at + c] = fill[c];
  }
  rect(x, y, w, h, fill) {
    for (let py = Math.round(y); py < Math.round(y + h); py++)
      for (let px = Math.round(x); px < Math.round(x + w); px++) this.pixel(px, py, fill);
  }
  ellipse(cx, cy, rx, ry, fill) {
    for (let y = Math.floor(cy - ry); y <= Math.ceil(cy + ry); y++) {
      for (let x = Math.floor(cx - rx); x <= Math.ceil(cx + rx); x++) {
        if (((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1) this.pixel(x, y, fill);
      }
    }
  }
  line(x1, y1, x2, y2, fill, thickness = 1) {
    const steps = Math.ceil(Math.max(Math.abs(x2 - x1), Math.abs(y2 - y1)) * 2) || 1;
    for (let s = 0; s <= steps; s++) {
      const x = x1 + (x2 - x1) * s / steps;
      const y = y1 + (y2 - y1) * s / steps;
      if (thickness <= 1) this.pixel(x, y, fill);
      else this.ellipse(x, y, thickness / 2, thickness / 2, fill);
    }
  }
  polygon(points, fill) {
    const minX = Math.floor(Math.min(...points.map(p => p[0])));
    const maxX = Math.ceil(Math.max(...points.map(p => p[0])));
    const minY = Math.floor(Math.min(...points.map(p => p[1])));
    const maxY = Math.ceil(Math.max(...points.map(p => p[1])));
    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        let inside = false;
        for (let a = 0, b = points.length - 1; a < points.length; b = a++) {
          const [ax, ay] = points[a]; const [bx, by] = points[b];
          if (((ay > y) !== (by > y)) && (x < (bx - ax) * (y - ay) / (by - ay) + ax)) inside = !inside;
        }
        if (inside) this.pixel(x, y, fill);
      }
    }
  }
}

export function newMask(w = W, h = H) { return new Canvas(w, h); }

/** Blend two RGB colors; returns opaque RGBA. */
export function mix(a, b, amount) {
  return [0, 1, 2].map(i => Math.round(a[i] * (1 - amount) + b[i] * amount)).concat(255);
}

function color(value, fallback) {
  const hex = typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value : fallback;
  return [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16), 255];
}

/** Derive the 8-tone palette custom drawings paint with. */
export function buildPalette(colorHex = '#e8a080', accentHex = '#ffe0a3') {
  const main = color(colorHex, '#e8a080');
  const accent = color(accentHex, '#ffe0a3');
  return {
    main, accent,
    light: mix(main, WHITE, .37),
    shine: mix(main, WHITE, .7),
    shade: mix(main, OUTLINE, .22),
    deep: mix(main, OUTLINE, .4),
    accentLight: mix(accent, WHITE, .4),
    accentShade: mix(accent, OUTLINE, .25),
  };
}

/** Stamp a mask onto the target canvas with automatic outline, shade and light.
    options.outline: override the edge color, or null to skip the outline pass. */
export function stampMask(target, mask, p, options = {}) {
  const edge = options.outline === undefined ? OUTLINE : options.outline;
  const has = (x, y) => x >= 0 && y >= 0 && x < mask.w && y < mask.h && mask.rgba[(y * mask.w + x) * 4 + 3] !== 0;
  if (edge) {
    for (let y = 0; y < mask.h; y++) {
      for (let x = 0; x < mask.w; x++) {
        if (!has(x, y) && (has(x - 1, y) || has(x + 1, y) || has(x, y - 1) || has(x, y + 1))) target.pixel(x, y, edge);
      }
    }
  }
  const rim = Math.max(1, Math.round((mask.w / W) * 2));   // shade rim scales with the grid
  for (let y = 0; y < mask.h; y++) {
    for (let x = 0; x < mask.w; x++) {
      if (!has(x, y)) continue;
      let fill = p.main;
      if (!has(x + rim, y) || !has(x, y + rim)) fill = p.shade;
      else if (!has(x - rim, y) || !has(x, y - Math.round(rim / 2))) fill = p.light;
      if (options.flat) fill = p.main;
      target.pixel(x, y, fill);
    }
  }
  return has;
}

export function borderedRect(c, x, y, w, h, fill, border = OUTLINE) {
  c.rect(x - 1, y, w + 2, h, border);
  c.rect(x, y - 1, w, h + 2, border);
  c.rect(x, y, w, h, fill);
}

export function borderedEllipse(c, x, y, rx, ry, fill, border = OUTLINE) {
  c.ellipse(x, y, rx + 1, ry + 1, border);
  c.ellipse(x, y, rx, ry, fill);
}

export function star(c, x, y, fill, size = 2) {
  c.line(x - size, y, x + size, y, fill);
  c.line(x, y - size, x, y + size, fill);
  c.pixel(x - 1, y - 1, fill);
  c.pixel(x + 1, y + 1, fill);
}

/** Pose/animation state for one frame. drawCharacter reacts to these fields.
    k scales pixel-quantities (anchors, gaze offsets) for hi-res drawing grids;
    s.y / s.squash stay in 48×52 units and are scaled by composeFrame. */
export function state(action, frame, count, look, k = 1) {
  const t = 2 * Math.PI * frame / count;
  const run = action === 'running-right' || action === 'running-left';
  const s = {
    action, frame, count, t, run, mirror: action === 'running-left',
    x: 0, y: 0, faceX: run ? 2 : 0, faceY: 0,
    eyeX: run ? 1 : 0, eyeY: 0,
    blink: action === 'idle' && frame === 4,
    left: [12, 35], right: [36, 35],
    leftFoot: [20, 43], rightFoot: [29, 43],
    squash: 0, look,
  };
  if (action === 'idle') {
    s.y = frame === 1 || frame === 2 ? -1 : 0;
    s.right[1] += [0, -1, 0, 1, 1, 0][frame];
  } else if (run) {
    const stride = Math.round(Math.sin(t) * 4);
    s.y = -Math.round(Math.abs(Math.cos(t)) * 2);
    s.left = [14 + stride, 31 - Math.round(Math.cos(t) * 3)];
    s.right = [34 - stride, 31 + Math.round(Math.cos(t) * 3)];
    s.leftFoot = [20 + stride, 42 - Math.max(0, Math.round(Math.cos(t) * 3))];
    s.rightFoot = [29 - stride, 42 - Math.max(0, -Math.round(Math.cos(t) * 3))];
  } else if (action === 'waving') {
    s.y = frame % 2 ? -1 : 0;
    s.right = [[38, 19], [40, 21], [37, 19], [39, 23]][frame];
    s.eyeX = 1;
  } else if (action === 'jumping') {
    s.y = -Math.round(Math.sin(frame / (count - 1) * Math.PI) * 4);
    s.squash = frame === 0 || frame === count - 1 ? 2 : 0;
    s.left = [11, s.y < 0 ? 25 : 35];
    s.right = [37, s.y < 0 ? 25 : 35];
    if (s.y < 0) { s.leftFoot = [17, 42]; s.rightFoot = [32, 42]; }
    s.eyeY = s.y < 0 ? -1 : 0;
  } else if (action === 'failed') {
    s.faceY = 1;
    s.y = frame % 4 < 2 ? 1 : 0;
    s.left = [14, 39]; s.right = [34, 39];
    s.eyeY = 1;
    s.blink = frame === 6;
  } else if (action === 'waiting') {
    s.eyeX = [-1, -1, 0, 1, 1, 0][frame];
    s.right = [34, 27 + frame % 2];
    s.leftFoot[1] -= frame === 3 || frame === 4 ? 1 : 0;
    s.blink = frame === 5;
  } else if (action === 'running') {
    // The agent's working state: seated typing, not locomotion.
    s.left = [20, 35 + frame % 2];
    s.right = [30, 36 - frame % 2];
    s.eyeY = 1;
    s.faceY = frame === 2 || frame === 5 ? 1 : 0;
  } else if (action === 'review') {
    s.left = [19, 36]; s.right = [35, 30 + frame % 2];
    s.eyeX = [1, 1, 0, -1, 0, 1][frame];
    s.eyeY = frame % 3 === 1 ? 1 : 0;
  } else if (action === 'look') {
    const angle = look * Math.PI / 8;
    s.eyeX = Math.round(Math.sin(angle) * 2);
    s.eyeY = -Math.round(Math.cos(angle) * 2);
    s.faceX = Math.round(Math.sin(angle));
    s.faceY = -Math.round(Math.cos(angle));
    s.left[0] += Math.round(Math.sin(angle));
    s.right[0] += Math.round(Math.sin(angle));
  }
  if (k !== 1) {
    for (const key of ['left', 'right', 'leftFoot', 'rightFoot']) {
      s[key][0] = Math.round(s[key][0] * k);
      s[key][1] = Math.round(s[key][1] * k);
    }
    for (const key of ['faceX', 'faceY', 'eyeX', 'eyeY']) s[key] = Math.round(s[key] * k);
  }
  return s;
}

/** Optional limbs helper: arms/legs from body anchors toward s.left/s.right etc. */
export function appendages(m, s, shoulderY = 30, hipY = 37, wings = false) {
  const thickness = wings ? 6 : 4;
  m.line(16, shoulderY, s.left[0], s.left[1], INK, thickness);
  m.line(32, shoulderY, s.right[0], s.right[1], INK, thickness);
  if (wings) {
    m.ellipse(s.left[0] + 1, s.left[1], 2, 3, INK);
    m.ellipse(s.right[0] - 1, s.right[1], 2, 3, INK);
  }
  m.line(20, hipY, s.leftFoot[0], s.leftFoot[1] - 1, INK, 4);
  m.line(28, hipY, s.rightFoot[0], s.rightFoot[1] - 1, INK, 4);
  m.ellipse(s.leftFoot[0] - .5, s.leftFoot[1], 2.5, 1, INK);
  m.ellipse(s.rightFoot[0] + .5, s.rightFoot[1], 2.5, 1, INK);
}

export function eye(c, x, y, s, options = {}) {
  if (s.blink) {
    c.line(x - 2, y + 1, x + 2, y + 1, OUTLINE);
    c.pixel(x - 2, y, OUTLINE); c.pixel(x + 2, y, OUTLINE);
    return;
  }
  if (s.action === 'failed') {
    c.line(x - 2, y, x + 2, y + 1, OUTLINE);
    c.rect(x, y + 1, 2, 2, OUTLINE);
    return;
  }
  const rx = options.big ? 4 : 3;
  const ry = options.big ? 4 : 3;
  c.ellipse(x, y, rx, ry, options.white || WHITE);
  const px = x + s.eyeX;
  const py = y + s.eyeY;
  c.rect(px - 1, py - 1, 2, 3, OUTLINE);
  c.pixel(px - 1, py - 1, WHITE);
}

export function face(c, s, y, gap = 10, options = {}) {
  const cx = 24 + s.faceX;
  y += s.faceY;
  eye(c, cx - gap / 2, y, s, options);
  eye(c, cx + gap / 2, y, s, options);
  if (options.beak) {
    c.polygon([[cx - 2, y + 4], [cx + 3, y + 4], [cx, y + 8]], OUTLINE);
    c.line(cx - 1, y + 4, cx + 1, y + 4, options.beak);
    c.pixel(cx, y + 5, options.beak);
  } else if (options.nose) {
    c.rect(cx - 1, y + 3, 3, 1, options.nose);
    c.pixel(cx, y + 4, OUTLINE);
    c.line(cx - 2, y + 5, cx + 2, y + 5, OUTLINE);
    c.pixel(cx - 3, y + 4, OUTLINE); c.pixel(cx + 3, y + 4, OUTLINE);
  } else if (s.action === 'failed') {
    c.line(cx - 1, y + 5, cx + 1, y + 5, OUTLINE);
    c.pixel(cx - 2, y + 6, OUTLINE); c.pixel(cx + 2, y + 6, OUTLINE);
  } else if (s.action === 'jumping' && s.y < 0) {
    c.ellipse(cx, y + 5, 1, 2, OUTLINE);
  } else {
    c.line(cx - 1, y + 5, cx + 1, y + 5, OUTLINE);
    c.pixel(cx - 2, y + 4, OUTLINE); c.pixel(cx + 2, y + 4, OUTLINE);
  }
  c.rect(cx - gap / 2 - 2, y + 4, 3, 1, CHEEK);
  c.rect(cx + gap / 2, y + 4, 3, 1, CHEEK);
}

/**
 * Anti-aliased drawing surface for smooth (non-pixel-art) styles — the sticker
 * / jelly / glow look the chunky Canvas cannot express. Same primitive names
 * as Canvas (plus roundRect / arc / *O outlined variants), rasterized with
 * 4×4 supersampled coverage and straight-alpha source-over blending, so
 * translucent fills and layering work. Colors may carry alpha: [r,g,b,a].
 */
export class SmoothCanvas {
  constructor(w = W, h = H) { this.w = w; this.h = h; this.rgba = Buffer.alloc(w * h * 4); }
  blend(x, y, fill) {
    x = Math.round(x); y = Math.round(y);
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    const a = fill[3] === undefined ? 255 : fill[3];
    if (a <= 0) return;
    const at = (y * this.w + x) * 4;
    if (a >= 255) {
      for (let c = 0; c < 4; c++) this.rgba[at + c] = fill[c];
      return;
    }
    const dstA = this.rgba[at + 3];
    const sa = a / 255;
    const da = dstA / 255;
    const oa = sa + da * (1 - sa);
    if (oa <= 0.002) return;
    for (let c = 0; c < 3; c++) {
      this.rgba[at + c] = Math.round((fill[c] * sa + this.rgba[at + c] * da * (1 - sa)) / oa);
    }
    this.rgba[at + 3] = Math.round(oa * 255);
  }
  pixel(x, y, fill) { this.blend(x, y, fill); }
  cover(x0, y0, x1, y1, test, fill) {
    const fa = fill[3] === undefined ? 255 : fill[3];
    if (fa <= 0) return;
    for (let y = Math.round(y0) - 1; y <= Math.round(y1) + 1; y++) {
      if (y < 0 || y >= this.h) continue;
      for (let x = Math.round(x0) - 1; x <= Math.round(x1) + 1; x++) {
        if (x < 0 || x >= this.w) continue;
        let hits = 0;
        for (let j = 0; j < 4; j++) {
          const py = y - .5 + (j + .5) * .25;
          for (let i = 0; i < 4; i++) if (test(x - .5 + (i + .5) * .25, py)) hits++;
        }
        if (hits) this.blend(x, y, [fill[0], fill[1], fill[2], Math.round(fa * hits / 16)]);
      }
    }
  }
  rect(x, y, w, h, fill) {
    this.cover(x, y, x + w, y + h, (px, py) => px >= x && px <= x + w && py >= y && py <= y + h, fill);
  }
  roundRect(x, y, w, h, r, fill) {
    r = Math.max(0, Math.min(r, w / 2, h / 2));
    this.cover(x, y, x + w, y + h, (px, py) => {
      if (px < x || px > x + w || py < y || py > y + h) return false;
      const qx = Math.max(x + r - px, px - (x + w - r), 0);
      const qy = Math.max(y + r - py, py - (y + h - r), 0);
      return qx * qx + qy * qy <= r * r;
    }, fill);
  }
  ellipse(cx, cy, rx, ry, fill) {
    rx = Math.max(rx, .01); ry = Math.max(ry, .01);
    this.cover(cx - rx, cy - ry, cx + rx, cy + ry,
      (px, py) => ((px - cx) / rx) ** 2 + ((py - cy) / ry) ** 2 <= 1, fill);
  }
  line(x1, y1, x2, y2, fill, thickness = 3) {
    const r = thickness / 2;
    const dx = x2 - x1, dy = y2 - y1;
    const len2 = dx * dx + dy * dy || 1;
    const pad = r + 1;
    this.cover(Math.min(x1, x2) - pad, Math.min(y1, y2) - pad, Math.max(x1, x2) + pad, Math.max(y1, y2) + pad,
      (px, py) => {
        const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / len2));
        const ex = x1 + t * dx - px, ey = y1 + t * dy - py;
        return ex * ex + ey * ey <= r * r;
      }, fill);
  }
  arc(cx, cy, r, a0, a1, fill, thickness = 3) {
    const steps = Math.max(4, Math.round(Math.abs(a1 - a0) * r / 3));
    let px = cx + Math.cos(a0) * r, py = cy + Math.sin(a0) * r;
    for (let i = 1; i <= steps; i++) {
      const a = a0 + (a1 - a0) * i / steps;
      const nx = cx + Math.cos(a) * r, ny = cy + Math.sin(a) * r;
      this.line(px, py, nx, ny, fill, thickness);
      px = nx; py = ny;
    }
  }
  polygon(points, fill) {
    const xs = points.map(pt => pt[0]), ys = points.map(pt => pt[1]);
    this.cover(Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys), (px, py) => {
      let inside = false;
      for (let a = 0, b = points.length - 1; a < points.length; b = a++) {
        const [ax, ay] = points[a]; const [bx, by] = points[b];
        if (((ay > py) !== (by > py)) && (px < (bx - ax) * (py - ay) / (by - ay) + ax)) inside = !inside;
      }
      return inside;
    }, fill);
  }
  ellipseO(cx, cy, rx, ry, ow, fill, outline) {
    this.ellipse(cx, cy, rx + ow, ry + ow, outline);
    this.ellipse(cx, cy, rx, ry, fill);
  }
  roundRectO(x, y, w, h, r, ow, fill, outline) {
    this.roundRect(x - ow, y - ow, w + 2 * ow, h + 2 * ow, r + ow, outline);
    this.roundRect(x, y, w, h, r, fill);
  }
  lineO(x1, y1, x2, y2, ow, fill, outline, thickness = 6) {
    this.line(x1, y1, x2, y2, outline, thickness + 2 * ow);
    this.line(x1, y1, x2, y2, fill, thickness);
  }
  polygonO(points, ow, fill, outline) {
    this.polygon(points, outline);
    const cx = points.reduce((sum, pt) => sum + pt[0], 0) / points.length;
    const cy = points.reduce((sum, pt) => sum + pt[1], 0) / points.length;
    const avg = points.reduce((sum, pt) => sum + Math.hypot(pt[0] - cx, pt[1] - cy), 0) / points.length;
    const t = Math.max(0, Math.min(.8, ow / Math.max(avg, .01)));
    this.polygon(points.map(([x, y]) => [x + (cx - x) * t, y + (cy - y) * t]), fill);
  }
}

/**
 * Draw one composed frame: run drawCharacter on a neutral canvas, then apply
 * the pose transform (vertical bob, jump squash, left-run mirror). drawProps
 * (optional) paints action props (laptop, magnifier, …) after the character.
 * k selects the drawing grid: 1 = 48×52 chunky Canvas (default), 2/4 = scaled
 * grid where the character layer is a SmoothCanvas (anti-aliased style).
 * @returns {Buffer} (W*k)*(H*k)*4 RGBA
 */
export function composeFrame(drawCharacter, drawProps, p, action, index, count, look = null, seed = 1, k = 1) {
  const w = W * k, h = H * k;
  const frame = new Canvas(w, h);
  const character = k === 1 ? new Canvas() : new SmoothCanvas(w, h);
  const s = state(action, index, count, look, k);
  drawCharacter(character, p, s, seed >>> 0);
  if (drawProps) drawProps(character, p, s);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const at = (y * w + x) * 4;
      if (character.rgba[at + 3] === 0) continue;
      let py = y + s.y * k;
      if (s.squash) py = Math.round(43 * k - (43 * k - y) * (1 - s.squash / 32));
      const px = s.mirror ? w - 1 - x : x;
      frame.pixel(px, py, character.rgba.subarray(at, at + 4));
    }
  }
  return frame.rgba;
}

/**
 * Assemble the full v2 atlas (1536×2288, 8×11 grid) from custom drawing hooks.
 * options.scale: 1 (default, 48×52 chunky grid) | 2 | 4 (hi-res SmoothCanvas
 * grid). Cells stay 192×208 regardless; 48*scale must divide into 4.
 * @param {{color?: string, accent?: string, seed?: number, scale?: number,
 *          drawCharacter: Function, drawProps?: Function|null}} options
 * @returns {{width: number, height: number, rgba: Buffer}}
 */
export function buildAtlas(options) {
  if (!options || typeof options.drawCharacter !== 'function') {
    throw new Error('drawCharacter(canvas, palette, state, seed) is required');
  }
  const k = [1, 2, 4].includes(options.scale) ? options.scale : 1;
  const gw = W * k, gh = H * k, f = SCALE / k;
  const p = buildPalette(options.color, options.accent);
  const seed = Number.isSafeInteger(options.seed) ? options.seed : 1;
  const width = 8 * W * SCALE;
  const height = 11 * H * SCALE;
  const rgba = Buffer.alloc(width * height * 4);
  const put = (row, col, frame) => {
    for (let y = 0; y < gh; y++) {
      for (let x = 0; x < gw; x++) {
        const src = (y * gw + x) * 4;
        if (!frame[src + 3]) continue;
        for (let dy = 0; dy < f; dy++) {
          for (let dx = 0; dx < f; dx++) {
            const dst = (((row * gh + y) * f + dy) * width + (col * gw + x) * f + dx) * 4;
            frame.copy(rgba, dst, src, src + 4);
          }
        }
      }
    }
  };
  for (let row = 0; row < ACTIONS.length; row++) {
    for (let col = 0; col < COUNTS[row]; col++) {
      put(row, col, composeFrame(options.drawCharacter, options.drawProps ?? null, p, ACTIONS[row], col, COUNTS[row], null, seed, k));
    }
  }
  for (let direction = 0; direction < 16; direction++) {
    put(9 + Math.floor(direction / 8), direction % 8, composeFrame(options.drawCharacter, options.drawProps ?? null, p, 'look', direction, 16, direction, seed, k));
  }
  return { width, height, rgba };
}

/** Crop one 192×208 cell from a v2 atlas. */
export function cropCell(atlas, row, col) {
  const cell = Buffer.alloc(192 * 208 * 4);
  for (let y = 0; y < 208; y++) {
    const start = ((row * 208 + y) * atlas.width + col * 192) * 4;
    atlas.rgba.copy(cell, y * 192 * 4, start, start + 192 * 4);
  }
  return cell;
}

/** Contact-sheet layout: 9 action representatives + 4 gaze directions. */
export const CONTACT_CELLS = [
  { name: 'idle', row: 0, col: 0 },
  { name: 'running-right', row: 1, col: 2 },
  { name: 'running-left', row: 2, col: 2 },
  { name: 'waving', row: 3, col: 1 },
  { name: 'jumping', row: 4, col: 2 },
  { name: 'failed', row: 5, col: 0 },
  { name: 'waiting', row: 6, col: 0 },
  { name: 'running', row: 7, col: 0 },
  { name: 'review', row: 8, col: 2 },
  { name: 'look-up', row: 9, col: 0 },
  { name: 'look-right', row: 9, col: 4 },
  { name: 'look-down', row: 10, col: 0 },
  { name: 'look-left', row: 10, col: 4 },
];

/** Compose the visual-review contact sheet on a checkerboard background. */
export function makeContactSheet(atlas) {
  const cols = 5, rows = 3, gap = 12, tile = 24;
  const cw = 192, ch = 208;
  const width = cols * cw + (cols + 1) * gap;
  const height = rows * ch + (rows + 1) * gap;
  const rgba = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = (y * width + x) * 4;
      const light = (Math.floor(x / tile) + Math.floor(y / tile)) % 2 === 0;
      const v = light ? 235 : 205;
      rgba[at] = v; rgba[at + 1] = v; rgba[at + 2] = v; rgba[at + 3] = 255;
    }
  }
  CONTACT_CELLS.forEach((cell, i) => {
    const ox = gap + (i % cols) * (cw + gap);
    const oy = gap + Math.floor(i / cols) * (ch + gap);
    const frame = cropCell(atlas, cell.row, cell.col);
    for (let y = 0; y < ch; y++) {
      for (let x = 0; x < cw; x++) {
        const src = (y * cw + x) * 4;
        if (!frame[src + 3]) continue;
        const dst = ((oy + y) * width + ox + x) * 4;
        frame.copy(rgba, dst, src, src + 4);
      }
    }
  });
  return { width, height, rgba };
}

/** Serialize viewer payload data safely and inject it into the HTML template. */
export function viewerHtml(data) {
  const json = JSON.stringify(data)
    .replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  const template = readFileSync(path.join(HERE, '../assets/viewer.html'), 'utf8');
  if ((template.match(/__PET_PAYLOAD__/g) || []).length !== 1) throw new Error('Viewer template must contain exactly one payload placeholder');
  return template.replace('__PET_PAYLOAD__', () => json);
}
