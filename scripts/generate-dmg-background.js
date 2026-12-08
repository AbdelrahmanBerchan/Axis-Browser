#!/usr/bin/env node
'use strict';

/**
 * Resizes the bundled DMG artwork to electron-builder dimensions (660×400 / @2x).
 * Place the source image at assets/dmg/source-background.jpg (or .png).
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'assets', 'dmg');
const CANDIDATES = [
  path.join(OUT_DIR, 'source-background.jpg'),
  path.join(OUT_DIR, 'source-background.png'),
  path.join(OUT_DIR, 'background-source.jpg')
];

function findSource() {
  for (const p of CANDIDATES) {
    if (fs.existsSync(p)) return p;
  }
  const existing = path.join(OUT_DIR, 'background.png');
  if (fs.existsSync(existing)) {
    console.warn('No source-background image; keeping existing background.png');
    return null;
  }
  throw new Error(
    'Missing DMG artwork. Add assets/dmg/source-background.jpg then run npm run generate:dmg-background'
  );
}

function sipsResize(src, dest, width, height) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  execFileSync('sips', ['-z', String(height), String(width), src, '--out', dest], { stdio: 'inherit' });
}

function main() {
  const src = findSource();
  if (!src) return;
  sipsResize(src, path.join(OUT_DIR, 'background.png'), 660, 400);
  sipsResize(path.join(OUT_DIR, 'background.png'), path.join(OUT_DIR, 'background@2x.png'), 1320, 800);
  console.log('Wrote', path.join(OUT_DIR, 'background.png'));
  console.log('Wrote', path.join(OUT_DIR, 'background@2x.png'));
}

main();
