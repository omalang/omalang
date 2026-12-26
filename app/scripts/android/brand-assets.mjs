// From the repo root: node app/scripts/android/brand-assets.mjs (requires rsvg-convert and magick on PATH).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const app = realpathSync(fileURLToPath(new URL('../../', import.meta.url)));
const res = join(app, 'android/app/src/main/res');
// Omalang's default manifest ground: Everforest dark in src/lib/appearance/ids.ts.
const background = '#2d353b';
const cells = 16;
const source = readFileSync(join(app, 'public/omalang-icon.svg'));
// Update this digest only when replacement artwork has been reviewed.
const sourceSha256 = '44cb5674561ade50ae0cce6a7cfe2757d5d1773c858cd0e21d44c3be2278aa92';
if (createHash('sha256').update(source).digest('hex') !== sourceSha256) {
  throw new Error('Omalang artwork does not match the reviewed SVG digest');
}
const svg = source.toString('utf8')
  .replace(/fill="var\(--[\w-]+,\s*(#[\da-fA-F]+)\)"/g, 'fill="$1"');

const tools = { maxBuffer: 8 * 1024 * 1024 };

function checkedPath(path) {
  const resolved = lstatSync(path, { throwIfNoEntry: false })
    ? realpathSync(path)
    : join(realpathSync(dirname(path)), basename(path));
  if (resolved !== path) throw new Error(`Refusing redirected resource path: ${path}`);
  return path;
}

function renderMark(size) {
  const rasterSize = Math.ceil(size / cells) * cells;
  const png = execFileSync('rsvg-convert', [
    '--width', String(rasterSize), '--height', String(rasterSize),
  ], { ...tools, input: svg });
  if (size === rasterSize) return png;

  return execFileSync('magick', [
    'png:-', '-filter', 'point', '-resize', `${size}x${size}`, 'png:-',
  ], { ...tools, input: png });
}

function replacePng(file, kind) {
  const dimensions = execFileSync('magick', [
    'identify', '-ping', '-format', '%w %h', checkedPath(file),
  ], { encoding: 'utf8' });
  const [width, height] = dimensions.split(' ').map(Number);
  const shortSide = Math.min(width, height);
  const foreground = kind === 'foreground';
  const round = kind === 'round';
  const canvas = ['-size', `${width}x${height}`, `xc:${foreground || round ? 'none' : background}`];

  if (round) {
    const center = (width - 1) / 2;
    canvas.push('-fill', background, '-draw', `circle ${center},${center} ${center},0`);
  }

  // The SVG's outer cells are empty. 60/108 fits its artwork inside the circular
  // 66/108 adaptive safe zone. A 2/7 splash canvas gives 1/4 visible artwork.
  const scale = { foreground: 60 / 108, round: 3 / 4, launcher: 7 / 8, splash: 2 / 7 }[kind];
  const mark = renderMark(Math.floor(shortSide * scale));
  const image = execFileSync('magick', [
    ...canvas, 'png:-', '-gravity', 'center', '-compose', 'over', '-composite',
    '-strip', '-define', 'png:exclude-chunks=all', 'PNG32:-',
  ], { ...tools, input: mark });
  writeFileSync(checkedPath(file), image);
}

for (const directory of readdirSync(checkedPath(res))) {
  const path = join(res, directory);
  if (/^mipmap-.*dpi$/.test(directory)) {
    replacePng(join(path, 'ic_launcher.png'), 'launcher');
    replacePng(join(path, 'ic_launcher_round.png'), 'round');
    replacePng(join(path, 'ic_launcher_foreground.png'), 'foreground');
  } else if (directory === 'drawable' || directory.startsWith('drawable-')) {
    if (readdirSync(checkedPath(path)).includes('splash.png')) replacePng(join(path, 'splash.png'), 'splash');
  }
}

writeFileSync(checkedPath(join(res, 'values/ic_launcher_background.xml')), `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="ic_launcher_background">${background}</color>
</resources>`);
