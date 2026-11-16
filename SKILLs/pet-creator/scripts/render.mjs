/* Six reference species for the Tianlai pet toolkit — SIX DISTINCT ART STYLES.
   Each drawing demonstrates a complete rendering formula (outline treatment,
   palette structure, shading, facial system) so custom modules can pick the
   style family that fits the request instead of sharing one look:
     robot — CRT terminal chunky pixels: monochrome navy chassis, selective
             edges, phosphor screen with kaomoji symbols (codex-pet energy)
     cat   — smooth sticker chibi: thick chocolate outline, two cel tones,
             one saturated accent, big glossy eyes (小圆 energy)
     owl   — flat cut-paper poster: zero outlines, bold geometry, folk chevrons
     slime — translucent jelly: layered alpha, bright nucleus, rising bubbles
     sprout— thin-line sketch: 3px strokes, hatching, watercolor-ish fills
     flame — neon on dark: near-black silhouette with a layered glowing core
   Read the species closest to the wanted style, then draw an ORIGINAL
   character in that style family. No network, dependencies or copied artwork. */
import {
  Canvas, SmoothCanvas, mix, W, H, INK, WHITE, CHEEK, OUTLINE, buildAtlas,
} from './toolkit.mjs';

const rgb = hex => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16), 255];
const tone = (col, hex, amount) => mix(col, rgb(hex), amount);
const lerpPts = (points, t) => {
  const cx = points.reduce((sum, pt) => sum + pt[0], 0) / points.length;
  const cy = points.reduce((sum, pt) => sum + pt[1], 0) / points.length;
  return points.map(([x, y]) => [x + (cx - x) * t, y + (cy - y) * t]);
};

export const SPECIES = Object.freeze(['robot', 'cat', 'owl', 'slime', 'sprout', 'flame']);
export const PALETTES = Object.freeze({
  robot: { color: '#4a5378', accent: '#7bf0c4' },
  cat: { color: '#f6e7cf', accent: '#ff8a5c' },
  owl: { color: '#5d4b73', accent: '#ff8b6b' },
  slime: { color: '#7fd6c0', accent: '#ffd97a' },
  sprout: { color: '#a8c98e', accent: '#d98a5f' },
  flame: { color: '#241b2e', accent: '#ffab4a' },
});
const SCALES = { robot: 1, owl: 1, cat: 4, slime: 4, sprout: 4, flame: 4 };

/* ---------------------------------------------------------------- robot —
   CRT terminal companion. Chunky 48×52 pixels; the expressiveness lives in
   the phosphor screen (kaomoji states, scanlines, blinking beacon), not in
   outline/shading. Selective bottom/right edge replaces a full outline. */
function robot(c, p, s, seed) {
  const navy = tone(p.main, '#141a30', .55);
  const deep = tone(p.main, '#0b1024', .78);
  const hi = mix(navy, WHITE, .2);
  const screen = rgb('#0c1124');
  const scan = rgb('#161d3e');
  const dim = s.action === 'failed';
  const glow = f => mix(mix(p.accent, screen, 1 - f), screen, dim ? (s.frame >= 4 ? .65 : .3) : 0);
  const g = glow(1);
  // antenna (droops when failed)
  const droop = dim ? 3 : 0;
  c.line(24, 15, 24 + droop, 8, navy, 1);
  c.rect(23 + droop, 6, 2, 2, dim ? tone(p.accent, '#5a2430', .55) : (s.frame % 3 === 0 ? p.accent : tone(p.accent, '#0c1124', .45)));
  // side bolts
  c.rect(11, 23, 2, 5, deep);
  c.rect(35, 23, 2, 5, deep);
  // chassis slab: knocked corners + selective edges (no full outline)
  c.rect(14, 16, 20, 25, navy);
  c.rect(13, 17, 22, 23, navy);
  c.rect(14, 16, 20, 1, hi);
  c.rect(13, 17, 1, 23, hi);
  c.rect(14, 40, 20, 1, deep);
  c.rect(34, 17, 1, 23, deep);
  // screen + scanlines
  c.rect(15, 20, 18, 13, screen);
  for (let i = 0; i < 4; i++) c.rect(15, 22 + i * 3, 18, 1, scan);
  // phosphor face
  const ey = 24 + s.eyeY;
  for (const x of [19 + s.eyeX, 26 + s.eyeX]) {
    if (s.blink) c.rect(x, ey + 1, 3, 1, glow(.8));
    else if (dim) { // X X
      c.pixel(x, ey, g); c.pixel(x + 1, ey + 1, g); c.pixel(x + 2, ey + 2, g);
      c.pixel(x, ey + 2, g); c.pixel(x + 2, ey, g);
    } else if (s.action === 'waving') { // ^ ^
      c.pixel(x, ey + 1, g); c.pixel(x + 1, ey, g); c.pixel(x + 2, ey + 1, g);
    } else if (s.action === 'jumping' && s.y < 0) { // O O
      c.rect(x, ey, 3, 1, g); c.rect(x, ey + 2, 3, 1, g);
      c.pixel(x, ey + 1, g); c.pixel(x + 2, ey + 1, g);
    } else c.rect(x, ey, 3, 2, g);
  }
  const my = 29 + s.eyeY;
  if (dim) { c.rect(22, my, 4, 1, glow(.5)); c.pixel(21, my + 1, glow(.5)); c.pixel(26, my + 1, glow(.5)); }
  else if (s.action === 'jumping' && s.y < 0) {
    c.rect(22, my, 3, 1, g); c.rect(22, my + 2, 3, 1, g);
    c.pixel(22, my + 1, g); c.pixel(24, my + 1, g);
  } else c.rect(21, my, 6, 1, g);
  if (s.action === 'waiting') c.rect(15 + (s.frame * 3) % 16, 31, 2, 1, glow(.7)); // cursor
  // chest: status LED, vents, seed emblem
  c.rect(16, 35, 2, 2, s.frame % 2 ? g : glow(.45));
  for (let i = 0; i < 3; i++) c.rect(26, 35 + i * 2, 6, 1, deep);
  if (seed % 3 === 0) { c.rect(16, 39, 5, 1, glow(.5)); c.pixel(18, 38, glow(.8)); }
  else if (seed % 3 === 1) { c.pixel(17, 38, glow(.7)); c.pixel(19, 39, glow(.7)); c.pixel(21, 38, glow(.7)); }
  else c.rect(16, 38, 2, 2, glow(.6));
  // limbs + feet
  c.line(13, 27, s.left[0], s.left[1], navy, 3);
  c.line(35, 27, s.right[0], s.right[1], navy, 3);
  c.rect(s.left[0] - 1, s.left[1] - 1, 3, 3, deep);
  c.rect(s.right[0] - 1, s.right[1] - 1, 3, 3, deep);
  c.rect(s.leftFoot[0] - 3, s.leftFoot[1] - 1, 6, 2, deep);
  c.rect(s.rightFoot[0] - 3, s.rightFoot[1] - 1, 6, 2, deep);
}

/* ------------------------------------------------------------------- cat —
   Smooth sticker chibi (GRID 4): 7px chocolate outline, two cel tones, one
   saturated accent (collar + bell), big glossy eyes with double highlights. */
function cat(c, p, s, seed) {
  const OC = rgb('#3a2a28');
  const main = p.main;
  const belly = mix(main, WHITE, .45);
  const furLight = mix(main, WHITE, .32);
  const fx = s.faceX * .6, fy = s.faceY * .6;
  const sway = Math.round(Math.sin(s.t) * 5);
  // tail (behind everything)
  c.lineO(78, 150, 54 + sway, 138, 6, main, OC, 14);
  c.lineO(54 + sway, 138, 44 + sway * 2, 114, 6, main, OC, 12);
  // body + belly patch + arms + feet
  c.roundRectO(66, 124, 60, 44, 16, 7, main, OC);
  c.roundRect(74, 138, 44, 26, 12, belly);
  c.lineO(72, 134, s.left[0], s.left[1], 6, main, OC, 13);
  c.lineO(120, 134, s.right[0], s.right[1], 6, main, OC, 13);
  c.ellipseO(84, 166, 11, 8, 7, main, OC);
  c.ellipseO(112, 166, 11, 8, 7, main, OC);
  // ears (behind head) + inner ear
  const earL = [[68, 62], [56, 24], [100, 52]];
  const earR = [[124, 62], [136, 24], [92, 52]];
  c.polygonO(earL, 7, main, OC);
  c.polygonO(earR, 7, main, OC);
  c.polygon(lerpPts(earL, .42), mix(p.accent, WHITE, .3));
  c.polygon(lerpPts(earR, .42), mix(p.accent, WHITE, .3));
  // head + soft top light (the second cel tone)
  c.ellipseO(96, 86, 44, 40, 7, main, OC);
  c.ellipse(82, 60, 18, 9, furLight);
  // collar (peeking below chin) + bell
  c.roundRect(76, 124, 40, 12, 6, p.accent);
  c.ellipse(96, 140, 5.5, 5.5, mix(p.accent, WHITE, .55));
  c.rect(92.5, 139.2, 7, 1.4, OC);
  if (seed % 2) c.ellipse(96, 142, 1.5, 1.5, OC);
  else { c.rect(95, 141.5, 1.3, 1.3, OC); c.rect(96.3, 142.8, 1.3, 1.3, OC); }
  // face: glossy eyes
  const eyeD = rgb('#432b1d');
  const exo = s.eyeX * .8, eyo = s.eyeY * .8;
  for (const sx of [-1, 1]) {
    const px = 96 + sx * 16 + fx + exo, py = 86 + fy + eyo;
    if (s.action === 'failed') { // drooping closed eyes + wobbling tear
      c.line(px - 6, py + 2, px - 1, py, OC, 3.2);
      c.line(px + 1, py, px + 6, py + 2, OC, 3.2);
      if (sx === -1) c.ellipse(px + 1, py + 13 + s.frame % 2, 2.4, 3.4, [122, 190, 232, 230]);
    } else if (s.blink) {
      c.arc(px, py + 1, 5.5, Math.PI * .15, Math.PI * .85, OC, 3.2);
    } else {
      c.ellipse(px, py, 8.5, 10, eyeD);
      c.ellipse(px - 2.6, py - 3.6, 2.9, 3.3, rgb('#fffdf7'));
      c.ellipse(px + 2.6, py + 3.2, 1.5, 1.7, [255, 253, 247, 210]);
    }
  }
  c.polygonO([[92.5, 99], [99.5, 99], [96, 104.5]], 1.6, mix(p.accent, '#e0574f', .35), OC);
  const mx = 96 + fx, my = 105 + fy;
  if (s.action === 'failed') c.arc(mx, my + 2, 4, Math.PI * 1.15, Math.PI * 1.85, OC, 2.4);
  else if (s.action === 'jumping' && s.y < 0) c.ellipse(mx, my + 2, 3.6, 4.6, rgb('#5b3a2b'));
  else {
    c.arc(mx - 4, my, 4, Math.PI * .12, Math.PI * .88, OC, 2.4);
    c.arc(mx + 4, my, 4, Math.PI * .12, Math.PI * .88, OC, 2.4);
  }
  // whiskers + blush
  const wa = [OC[0], OC[1], OC[2], 140];
  for (const sx of [-1, 1]) {
    c.line(96 + sx * 40, 92 + fy, 96 + sx * 54, 88 + fy, wa, 2);
    c.line(96 + sx * 40, 97 + fy, 96 + sx * 54, 99 + fy, wa, 2);
    c.ellipse(96 + sx * 30 + fx * .5, 98 + fy * .5, 5, 3.4, [CHEEK[0], CHEEK[1], CHEEK[2], 130]);
  }
}

/* ------------------------------------------------------------------- owl —
   Flat cut-paper poster: zero outlines, three flat tones, bold geometry,
   huge solid eyes, folk-chevron belly. Motion reads as shape steps. */
function owl(c, p, s, seed) {
  const deep = tone(p.main, '#221a2e', .4);
  const cream = rgb('#f6eedd');
  const ink = rgb('#2c2536');
  const flap = Math.round(Math.sin(s.t) * 2);
  // wings (flat, tips flap with the frame phase)
  c.polygon([[14, 25], [8 + flap, 33], [16, 38], [18, 25]], deep);
  c.polygon([[34, 25], [40 - flap, 33], [32, 38], [30, 25]], deep);
  // paper-cream body egg + tail + tufts (light poster value, far from robot's navy slab)
  c.ellipse(24, 30, 11, 13, cream);
  c.polygon([[21, 41], [27, 41], [24, 46]], deep);
  c.polygon([[17, 18], [13, 10], [22, 14]], deep);
  c.polygon([[31, 18], [35, 10], [26, 14]], deep);
  // face medallion: deep disc + cream interior + accent folk brow bar
  c.ellipse(24, 20, 9, 8, deep);
  c.ellipse(24, 20, 7, 6, cream);
  c.rect(16, 13, 16, 2, p.accent);
  // eyes: solid discs with white pie highlights that follow the gaze
  const cx = 24 + s.faceX, cy = 20 + s.faceY;
  const px = cx + Math.round(s.eyeX), py = cy + Math.round(s.eyeY);
  if (s.blink || s.action === 'failed') {
    c.rect(cx - 7, cy + 1, 4, 1, ink);
    c.rect(cx + 3, cy + 1, 4, 1, ink);
    if (s.action === 'failed') { c.pixel(cx - 8, cy + 2, ink); c.pixel(cx + 7, cy + 2, ink); }
  } else {
    c.ellipse(cx - 4, cy, 3, 3, ink);
    c.ellipse(cx + 4, cy, 3, 3, ink);
    c.rect(px - 5, py - 1, 2, 2, WHITE);
    c.rect(px + 3, py - 1, 2, 2, WHITE);
  }
  c.polygon([[cx - 2, cy + 4], [cx + 2, cy + 4], [cx, cy + 7]], p.accent);
  // belly medallion + folk chevrons (seed picks 2 or 3 rows)
  c.ellipse(24, 34, 7, 7, deep);
  c.ellipse(24, 34, 6, 6, cream);
  for (let i = 0; i < (seed % 2 ? 3 : 2); i++) {
    const y = 31 + i * 3;
    c.pixel(22, y, deep); c.pixel(26, y, deep); c.pixel(24, y + 1, deep);
  }
  c.rect(s.leftFoot[0] - 2, s.leftFoot[1] - 1, 5, 2, p.accent);
  c.rect(s.rightFoot[0] - 1, s.rightFoot[1] - 1, 5, 2, p.accent);
}

/* ----------------------------------------------------------------- slime —
   Translucent jelly (GRID 4): layered alpha dome, bright nucleus, rising
   bubbles, glossy highlights. No dark outline anywhere — alpha IS the look. */
function slime(c, p, s, seed) {
  const gel = [p.main[0], p.main[1], p.main[2], 185];
  const gelDeep = [tone(p.main, '#0d6b57', .3)[0], tone(p.main, '#0d6b57', .3)[1], tone(p.main, '#0d6b57', .3)[2], 150];
  const rimTone = mix(p.main, WHITE, .5);
  const rim = [rimTone[0], rimTone[1], rimTone[2], 120];
  const breathe = s.run ? Math.round(Math.sin(s.t) * 2) : (s.action === 'idle' ? [0, 2, 2, 0, -2, 0][s.frame] : 0);
  const wob = Math.round(Math.sin(s.t) * 3);
  const def = s.action === 'failed' ? 7 : 0;
  const lean = s.faceX * 2.5;                              // whole dome drifts toward the gaze
  const rx = 52 - breathe + wob * .3 + def, ry = 42 + breathe - def;
  c.ellipse(96 + lean, 128, rx + 8, ry + 8, rim);          // aura
  c.ellipse(96 + lean, 128, rx, ry, gel);                  // dome
  c.ellipse(96 + lean * .6, 164, rx - (s.action === 'failed' ? 4 : 10), 8 + def * .4, gelDeep); // base puddle
  if (s.action === 'waving') {                             // blob arm stretches to the raised hand
    const ax = s.right[0], ay = s.right[1] + 6, sx0 = 118 + lean, sy0 = 118;
    const lite = [rimTone[0], rimTone[1], rimTone[2], 165];
    const armC = [gelDeep[0], gelDeep[1], gelDeep[2], 225];
    c.line(sx0, sy0, ax, ay, lite, 16);                    // light under-stroke separates arm from body
    c.line(sx0, sy0, ax, ay, armC, 9);
    c.ellipse(ax, ay, 9.5, 8.5, lite);
    c.ellipse(ax, ay, 6.5, 5.5, armC);
  }
  const rimGlow = mix(p.main, WHITE, .55);
  c.arc(96 + lean, 128, rx - 4, Math.PI * 1.08, Math.PI * 1.42, [rimGlow[0], rimGlow[1], rimGlow[2], 170], 6);
  c.ellipse(96 + lean + s.faceX * .6, 136, 24, 17, [p.accent[0], p.accent[1], p.accent[2], 215]);  // nucleus
  c.ellipse(90, 131, 7, 5, [255, 255, 255, 90]);
  for (let i = 0; i < 3; i++) {                            // rising bubbles
    const bx = 72 + ((i * 22 + seed * 7) % 50), by = 156 - ((s.frame * 7 + i * 19) % 58);
    c.ellipse(bx, by, 2.5 + i, 2.5 + i, [255, 255, 255, 85]);
  }
  c.ellipse(74, 94, 12, 7, [255, 255, 255, 225]);          // gloss
  c.ellipse(83, 86, 3.5, 3, [255, 255, 255, 245]);
  const fx = s.faceX * .6, fy = s.faceY * .6;
  const ink = rgb('#173b32');
  const exo = s.eyeX * .9, eyo = s.eyeY * .9;
  for (const sx of [-1, 1]) {
    const px = 96 + lean + sx * 12 + fx + exo + (sx * s.eyeX > 0 ? s.eyeX * .4 : 0), py = 106 + fy + eyo; // lead eye shifts further: perspective squeeze
    if (s.blink) c.line(px - 4, py, px + 4, py, ink, 2.6);
    else if (s.action === 'failed') c.line(px - 4, py + 1, px + 4, py - 1, ink, 2.6);
    else c.ellipse(px, py, 3.6, 5.4, ink);
  }
  const mx = 96 + lean + fx, my = 117 + fy;
  if (s.action === 'failed') {
    c.line(mx - 5, my + 1, mx - 1, my - 1, ink, 2.2);
    c.line(mx + 1, my - 1, mx + 5, my + 1, ink, 2.2);
  } else if (s.action === 'jumping' && s.y < 0) c.ellipse(mx, my, 3, 4, ink);
  else {
    c.arc(mx - 3.5, my - 1, 3.5, Math.PI * .15, Math.PI * .85, ink, 2.2);
    c.arc(mx + 3.5, my - 1, 3.5, Math.PI * .15, Math.PI * .85, ink, 2.2);
  }
  c.ellipse(74 + lean + fx, 112 + fy, 4.5, 3, [255, 170, 190, 110]);
  c.ellipse(118 + lean + fx, 112 + fy, 4.5, 3, [255, 170, 190, 110]);
}

/* ---------------------------------------------------------------- sprout —
   Thin-line sketch (GRID 4): 3px warm-gray strokes, muted fills, hatching,
   lash ticks and leaf veins — airy hand-drawn energy, no chunky outlines. */
function sprout(c, p, s, seed) {
  const LINE = [111, 90, 70, 235];
  const LINE_SOFT = [111, 90, 70, 130];
  const pot = tone(p.accent, '#8a5a3b', .25);
  const potHi = mix(pot, WHITE, .18);
  const leaf = p.main;
  const stemC = tone(p.main, '#3f6a35', .3);
  const ink = rgb('#3c3228');
  const sway = Math.round(Math.sin(s.t) * (s.run ? 9 : 6)) * (s.action === 'failed' ? .3 : 1) + s.faceX * 2.0;
  const droop = s.action === 'failed' ? 10 : 0;
  // stem (two gentle segments)
  c.lineO(96, 112, 92 + sway * .5, 90, 3, stemC, LINE, 7);
  c.lineO(92 + sway * .5, 90, 96 + sway, 70 + droop, 3, stemC, LINE, 7);
  // leaves + veins (seed picks which side grows bigger)
  const big = seed % 2 ? 1 : -1;
  c.polygonO([[96 + sway, 78 + droop], [62, 64 + droop * .6], [48, 38 + droop * .4], [84, 58 + droop]], 3, leaf, LINE);
  c.polygonO([[96 + sway, 74 + droop], [130 - big * 6, 60 + droop * .6], [142 - big * 6, 40 + droop * .4], [104, 56 + droop]], 3, leaf, LINE);
  c.line(60, 52 + droop * .5, 88 + sway * .8, 70 + droop, LINE_SOFT, 1.8);
  c.line(132 - big * 6, 52 + droop * .5, 102 + sway * .8, 66 + droop, LINE_SOFT, 1.8);
  // pot + rim + soil + hatching
  c.roundRectO(74, 116, 44, 44, 10, 3, pot, LINE);
  c.roundRectO(69, 108, 54, 15, 7, 3, potHi, LINE);
  c.ellipse(96, 108, 21, 3.2, [92, 72, 54, 215]);
  for (let i = 0; i < 3; i++) c.ellipse(82 + i * 14 + seed % 3 * 3, 106, 1.1, 1.1, [60, 46, 34, 150]);
  for (let i = 0; i < 4; i++) c.line(80 + i * 9, 146, 86 + i * 9, 155, [LINE[0], LINE[1], LINE[2], 110], 1.8);
  // thin arms with leaf mittens + root feet
  c.lineO(74, 132, s.left[0], s.left[1], 2.5, leaf, LINE, 6);
  c.lineO(118, 132, s.right[0], s.right[1], 2.5, leaf, LINE, 6);
  c.ellipseO(s.left[0], s.left[1], 5, 4, 2.5, leaf, LINE);
  c.ellipseO(s.right[0], s.right[1], 5, 4, 2.5, leaf, LINE);
  c.roundRectO(s.leftFoot[0] - 7, s.leftFoot[1] - 8, 14, 9, 4, 2.5, pot, LINE);
  c.roundRectO(s.rightFoot[0] - 7, s.rightFoot[1] - 8, 14, 9, 4, 2.5, pot, LINE);
  // face on the pot
  const fx = s.faceX * .6, fy = s.faceY * .6;
  const exo = s.eyeX * .8, eyo = s.eyeY * .8;
  for (const sx of [-1, 1]) {
    const px = 96 + sx * 11 + fx + exo, py = 130 + fy + eyo;
    if (s.blink) c.line(px - 3, py, px + 3, py, ink, 2.2);
    else {
      c.ellipse(px, py, 2.6, 3.2, ink);
      c.line(px + sx * 3.5, py - 4.5, px + sx * 5.5, py - 6, [ink[0], ink[1], ink[2], 150], 1.6);
    }
  }
  const mx = 96 + fx, my = 139 + fy;
  if (s.action === 'failed') c.arc(mx, my + 2, 3.5, Math.PI * 1.15, Math.PI * 1.85, ink, 2);
  else c.arc(mx, my - 1.5, 3.5, Math.PI * .15, Math.PI * .85, ink, 2);
  c.ellipse(79 + fx, 135 + fy, 3.8, 2.6, [255, 150, 130, 110]);
  c.ellipse(113 + fx, 135 + fy, 3.8, 2.6, [255, 150, 130, 110]);
}

/* ----------------------------------------------------------------- flame —
   Neon on dark (GRID 4): near-black silhouette, layered glowing core that
   flickers with the frame, ember sparks, glowing slit eyes. No outline —
   the light comes from inside. */
function flame(c, p, s, seed) {
  const body = mix(rgb('#1c1526'), p.main, .15);
  const a = p.accent;
  const dim = s.action === 'failed';
  const flick = dim ? -4 : Math.sin(s.t) * 5;              // failed: flame licks droop
  const look = s.faceX * 1.6;                              // whole flame leans toward the gaze
  const bright = rgb('#ffdf9e');
  const pts = [
    [62, 128], [54, 96], [70, 102], [74 + look * .7, 64 + flick], [90, 92],
    [96 + look, 44 + flick * 1.4], [102, 92], [118 + look * .7, 64 - flick], [126, 102], [142, 96], [134, 128],
  ];
  const shrink = (list, f, cx, cy) => list.map(([x, y]) => [cx + (x - cx) * f, cy + (y - cy) * f]);
  // outer glow rim — keeps the near-black silhouette readable on dark backgrounds
  c.polygon(shrink(pts, 1.16, 96, 118), [a[0], a[1], a[2], dim ? 30 : 60]);
  c.ellipse(96, 140, 42, 33, [a[0], a[1], a[2], dim ? 26 : 50]);
  // silhouette (melts wider when failed)
  c.polygon(pts, body);
  c.ellipse(96, 140, dim ? 40 : 36, dim ? 30 : 28, body);
  // layered glow core (dims when failed)
  c.polygon(shrink(pts, .58, 96, 118), [a[0], a[1], a[2], dim ? 60 : 150]);
  c.ellipse(96, 136, 21, 17, [a[0], a[1], a[2], dim ? 90 : 160]);
  c.polygon(shrink(pts, .3, 96, 122), [a[0], a[1], a[2], dim ? 120 : 235]);
  c.ellipse(96, 134, 9, 11, dim ? [a[0], a[1], a[2], 160] : rgb('#fff6da'));
  // ember sparks rise when lively, fall as ash when failed (baseline high: jump lift is -16px)
  for (let i = 0; i < 2; i++) {
    const sx = 96 + (seed % 2 ? 18 : -18) * (i ? -1 : 1) + i * 6;
    const sy = dim ? 60 + (s.frame % 3) * 8 : 46 - (s.frame % 3) * 5 - i * 8;
    c.ellipse(sx, sy, 2.2, 2.2, [a[0], a[1], a[2], 80 + (s.frame + i) % 3 * 55]);
  }
  // glowing face
  const fx = s.faceX * .6, fy = s.faceY * .5;
  const exo = s.eyeX, eyo = s.eyeY;
  for (const sxi of [-1, 1]) {
    const px = 96 + sxi * 13 + fx + exo, py = 106 + fy + eyo;
    if (s.blink) c.line(px - 5, py, px + 5, py, [a[0], a[1], a[2], 170], 2.4);
    else if (dim) {
      c.line(px - 4, py - 2, px + 4, py + 2, [a[0], a[1], a[2], 190], 2.6);
      c.line(px - 4, py + 2, px + 4, py - 2, [a[0], a[1], a[2], 190], 2.6);
    } else {
      c.line(px - 5, py, px + 5, py, [a[0], a[1], a[2], 75], 11);
      c.line(px - 5, py, px + 5, py, bright, 4.5);
    }
  }
  const mx = 96 + fx, my = 120 + fy;
  c.line(mx - 5, my, mx + 5, my, [a[0], a[1], a[2], 70], 8);
  c.line(mx - 4, my, mx + 4, my, dim ? [a[0], a[1], a[2], 170] : bright, 2.8);
  // feet nubs + ground embers
  c.ellipse(82, 168, 8, 5, body);
  c.ellipse(110, 168, 8, 5, body);
  c.ellipse(74, 172, 2, 2, [a[0], a[1], a[2], 120]);
  c.ellipse(116, 173, 1.8, 1.8, [a[0], a[1], a[2], 100]);
}

const RENDERERS = { robot, cat, owl, slime, sprout, flame };

/* Per-style props: row 7 "running" is desk work, row 8 "review" inspects. */
function robotProps(c, p, s) {
  if (s.action === 'running') {
    const navy = tone(p.main, '#141a30', .55);
    const deep = tone(p.main, '#0b1024', .78);
    const a = p.accent;
    c.rect(11, 39, 27, 4, navy);
    c.rect(12, 43, 25, 1, deep);
    c.rect(13, 43, 2, 3, deep); c.rect(33, 43, 2, 3, deep); // desk legs
    c.rect(11, 39, 27, 1, [a[0], a[1], a[2], 130]);           // desk top edge glow
    c.rect(29, 27, 11, 8, [a[0], a[1], a[2], 95]);            // holo panel
    c.rect(29, 27, 11, 1, [a[0], a[1], a[2], 200]);
    for (let i = 0; i < 3; i++) c.rect(31, 29 + i * 2, 4 + (s.frame + i) % 3 * 2, 1, [a[0], a[1], a[2], 195]);
    c.rect(s.left[0] - 1, s.left[1] - 1, 3, 2, deep);
    c.rect(s.right[0] - 1, s.right[1] - 1, 3, 2, deep);
  } else if (s.action === 'review') {
    const lx = 31 + (s.frame === 2 || s.frame === 3 ? -1 : 0), ly = 28;
    const a = p.accent;
    c.ellipse(lx, ly, 5, 5, [a[0], a[1], a[2], 70]);
    c.ellipse(lx, ly, 4, 4, a);
    c.ellipse(lx, ly, 2, 2, tone(p.main, '#0b1024', .78));
    c.line(lx + 3, ly + 3, lx + 7, ly + 8, a, 2);
  }
}

function catProps(c, p, s) {
  const OC = rgb('#3a2a28');
  if (s.action === 'running') {
    c.roundRectO(56, 156, 80, 14, 6, 7, rgb('#d9b98c'), OC);   // wooden desk
    c.rect(62, 170, 5, 9, OC); c.rect(125, 170, 5, 9, OC);     // desk legs
    c.roundRectO(72, 148, 48, 12, 3, 5, rgb('#fffaf0'), OC);   // open notebook
    for (let i = 0; i < 2; i++) c.rect(78, 151 + i * 5, 18 + (s.frame + i) % 3 * 8, 1.5, [OC[0], OC[1], OC[2], 120]);
    c.ellipseO(s.left[0], s.left[1] - 3, 8, 6, 5, p.main, OC);
    c.ellipseO(s.right[0], s.right[1] - 3, 8, 6, 5, p.main, OC);
  } else if (s.action === 'review') {
    c.roundRectO(58, 142, 44, 26, 4, 6, rgb('#fffaf0'), OC);   // document
    for (let i = 0; i < 3; i++) c.rect(65, 149 + i * 6 + s.frame % 3, 16 + i * 3, 1.5, [OC[0], OC[1], OC[2], 120]);
    c.ellipseO(128, 134, 11, 11, 5, [255, 255, 255, 70], OC);  // magnifier
    c.arc(128, 134, 7, Math.PI * 1.05, Math.PI * 1.35, [255, 255, 255, 200], 3);
    c.lineO(137, 143, 148, 158, 6, OC, OC, 10);
  }
}

function owlProps(c, p, s) {
  const deep = tone(p.main, '#221a2e', .4);
  const cream = rgb('#f6eedd');
  if (s.action === 'running') {
    c.rect(12, 38, 26, 4, deep);
    c.rect(13, 37, 24, 2, cream);
    c.rect(14, 42, 2, 3, deep); c.rect(34, 42, 2, 3, deep); // desk legs
  } else if (s.action === 'review') {
    const lx = 33 + (s.frame % 2);
    c.ellipse(lx, 26, 4, 4, deep);
    c.ellipse(lx, 26, 2, 2, cream);
    c.line(lx + 3, 29, lx + 8, 35, deep, 2);
  }
}

function slimeProps(c, p, s) {
  if (s.action === 'running') {
    const deep = tone(p.main, '#0d6b57', .3);
    const desk = [deep[0], deep[1], deep[2], 245];
    c.roundRect(54, 158, 84, 12, 8, desk);                  // gel desk
    c.line(58, 158, 134, 158, [p.accent[0], p.accent[1], p.accent[2], 200], 4);
    c.rect(58, 170, 4, 8, desk); c.rect(130, 170, 4, 8, desk); // legs
  } else if (s.action === 'review') {
    c.ellipseO(126, 130, 11, 11, 4, [255, 255, 255, 110], [255, 255, 255, 190]);
    c.arc(126, 130, 7, Math.PI * 1.05, Math.PI * 1.4, [255, 255, 255, 220], 3);
    c.lineO(134, 138, 146, 154, 4, [p.main[0], p.main[1], p.main[2], 200], [255, 255, 255, 170], 8);
  }
}

function sproutProps(c, p, s) {
  const LINE = [111, 90, 70, 235];
  if (s.action === 'running') {
    c.line(58, 166, 134, 166, LINE, 5);
    c.line(64, 166, 64, 172, LINE, 4);
    c.line(128, 166, 128, 172, LINE, 4);
    c.roundRectO(70, 150, 48, 15, 3, 2.5, rgb('#fdf6e8'), LINE);
    for (let i = 0; i < 2; i++) c.rect(77, 154 + i * 5, 16 + (s.frame + i) % 3 * 7, 1.4, [LINE[0], LINE[1], LINE[2], 110]);
  } else if (s.action === 'review') {
    c.roundRectO(60, 142, 40, 24, 3, 2.5, rgb('#fdf6e8'), LINE);
    for (let i = 0; i < 3; i++) c.rect(67, 149 + i * 6, 12 + i * 3, 1.4, [LINE[0], LINE[1], LINE[2], 110]);
    c.ellipseO(124, 132, 9, 9, 2.5, [240, 250, 240, 80], LINE);
    c.lineO(131, 139, 142, 152, 5, LINE, LINE, 7);
  }
}

function flameProps(c, p, s) {
  const body = mix(rgb('#1c1526'), p.main, .15);
  const a = p.accent;
  if (s.action === 'running') {
    c.roundRect(56, 160, 80, 10, 5, body);
    c.line(60, 159, 132, 159, [a[0], a[1], a[2], 180], 3.5); // hot desk edge
    c.line(60, 170, 132, 170, [a[0], a[1], a[2], 90], 2);
    c.rect(62, 170, 3, 8, body); c.rect(127, 170, 3, 8, body); // desk legs
    for (let i = 0; i < 2; i++) c.rect(68 + i * 32, 150, 10 + (s.frame + i) % 3 * 6, 2.5, [a[0], a[1], a[2], 160]);
  } else if (s.action === 'review') {
    c.ellipseO(126, 130, 10, 10, 4, [a[0], a[1], a[2], 55], rgb('#ffd98e'));
    c.arc(126, 130, 6, Math.PI * 1.05, Math.PI * 1.4, [255, 240, 200, 220], 2.5);
    c.lineO(134, 138, 145, 153, 4, body, body, 8);
  }
}

const PROPS = { robot: robotProps, cat: catProps, owl: owlProps, slime: slimeProps, sprout: sproutProps, flame: flameProps };

/**
 * Build a v2 atlas from one of the six reference species.
 * @param {{species?: string, color?: string, accent?: string, seed?: number}} config
 * @returns {{width: number, height: number, rgba: Buffer}}
 */
export function createAtlas(config = {}) {
  config = {
    species: SPECIES.includes(config.species) ? config.species : 'cat',
    color: config.color,
    accent: config.accent,
    seed: Number.isSafeInteger(config.seed) ? config.seed : 1,
  };
  const defaults = PALETTES[config.species];
  return buildAtlas({
    color: config.color ?? defaults.color,
    accent: config.accent ?? defaults.accent,
    seed: config.seed,
    drawCharacter: RENDERERS[config.species],
    drawProps: PROPS[config.species],
    scale: SCALES[config.species],
  });
}

// Canvas is re-exported for convenience when studying these drawings.
export { Canvas };
