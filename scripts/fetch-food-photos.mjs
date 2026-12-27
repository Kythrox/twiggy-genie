/**
 * Fetch candidate food photographs from Wikimedia Commons for the discovery cards.
 *
 * Run in two steps:
 *   node scripts/fetch-food-photos.mjs candidates   # writes /tmp/food-cand and a manifest
 *   node scripts/fetch-food-photos.mjs pick         # writes public/img/food/*.webp + credits
 *
 * The pick step uses the choices in PICKS (Commons file titles) so the result is reproducible, and
 * records the licence and author for every file it writes.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'services/agent/public/img/food');
const candDir = '/tmp/food-cand';
const API = 'https://commons.wikimedia.org/w/api.php';

const SLOTS = {
  'north-indian': 'paneer butter masala',
  biryani: 'hyderabadi biryani',
  'south-indian': 'masala dosa',
  'street-food': 'pani puri chaat',
  desserts: 'gulab jamun',
  seafood: 'goan fish curry',
  chinese: 'chilli paneer indian chinese',
  healthy: 'sprouts salad',
  thali: 'indian thali',
  chai: 'masala chai',
};

/** Chosen Commons file titles, with the slot they fill. */
const PICKS = {
  'north-indian': 'Paneer butter masala 2.jpg',
  biryani: 'Hyderabadi Chicken Biryani.jpg',
  'south-indian': 'Masala dosa 2.jpg',
  'street-food': 'Aloo Tikki Chaat.JPG',
  desserts: 'Gulab jamun (Gibraltar, November 2020).jpg',
  seafood: 'Goan Mackerel Fish Curry Plate.jpg',
  chinese: 'Panner Chilli.jpg',
  thali: 'Indian Thali 01.jpg',
  chai: 'Masala Chai.JPG',
};

const OK_LICENCE = /^(cc0|cc by|cc-by|public domain|pd)/i;

const sleep = (ms) => execFileSync('sleep', [String(ms / 1000)]);

/** Commons asks for slow, identified clients; retry when it throttles. */
function api(params) {
  const url = `${API}?${new URLSearchParams({ format: 'json', ...params })}`;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const raw = execFileSync('curl', ['-sS', '-m', '30', '-A', 'TwiggyGenie/1.0 (demo)', url], {
      encoding: 'utf8',
    });
    try {
      return JSON.parse(raw);
    } catch {
      sleep(5000 * (attempt + 1));
    }
  }
  throw new Error(`Commons did not return JSON for ${url}`);
}

function candidates(term) {
  const data = api({
    action: 'query',
    generator: 'search',
    gsrsearch: `filetype:bitmap ${term}`,
    gsrnamespace: '6',
    gsrlimit: '12',
    prop: 'imageinfo',
    iiprop: 'url|size|extmetadata',
    iiurlwidth: '1000',
  });
  const pages = Object.values(data?.query?.pages || {});
  return pages
    .map((page) => {
      const info = page.imageinfo?.[0];
      const meta = info?.extmetadata || {};
      const licence = (meta.LicenseShortName?.value || '').trim();
      const artist = (meta.Artist?.value || '')
        .replace(/<[^>]+>/g, '')
        .replace(/\s+/g, ' ')
        .trim();
      return {
        title: page.title.replace(/^File:/, ''),
        licence,
        artist: artist.slice(0, 90),
        width: info?.width,
        height: info?.height,
        thumb: info?.thumburl,
        page: info?.descriptionurl,
      };
    })
    .filter((item) => item.thumb && OK_LICENCE.test(item.licence));
}

async function download(url, target) {
  execFileSync('curl', [
    '-sS',
    '-m',
    '60',
    '-L',
    '-A',
    'TwiggyGenie/1.0 (demo)',
    '-o',
    target,
    url,
  ]);
}

async function runCandidates() {
  mkdirSync(candDir, { recursive: true });
  const existingPath = join(candDir, 'manifest.json');
  const existingManifest = existsSync(existingPath)
    ? JSON.parse(execFileSync('cat', [existingPath], { encoding: 'utf8' }))
    : {};
  const manifest = Object.fromEntries(
    Object.entries(existingManifest).filter(([slot]) => SLOTS[slot]),
  );
  for (const [slot, term] of Object.entries(SLOTS)) {
    sleep(2500);
    const list = candidates(term).slice(0, 6);
    manifest[slot] = list.length ? list : existingManifest[slot] || [];
    for (let index = 0; index < list.length; index += 1) {
      const target = join(candDir, `${slot}-${index}.jpg`);
      if (!existsSync(target)) await download(list[index].thumb, target);
      list[index].file = target;
      console.log(`${slot}-${index}  ${list[index].licence}  ${list[index].title}`);
    }
  }
  writeFileSync('/tmp/food-cand/manifest.json', JSON.stringify(manifest, null, 2));
}

/** Center-crop to 3:2 and encode WebP at two widths. */
function encode(src, name) {
  for (const width of [1200, 640]) {
    const height = Math.round((width * 2) / 3);
    execFileSync(
      'ffmpeg',
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-y',
        '-i',
        src,
        '-vf',
        `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height}`,
        '-frames:v',
        '1',
        '-c:v',
        'libwebp',
        '-quality',
        '74',
        '-compression_level',
        '6',
        join(outDir, width === 1200 ? `${name}.webp` : `${name}-640.webp`),
      ],
      { stdio: 'inherit' },
    );
  }
}

async function runPick() {
  mkdirSync(outDir, { recursive: true });
  const manifest = JSON.parse(
    execFileSync('cat', ['/tmp/food-cand/manifest.json'], { encoding: 'utf8' }),
  );
  const credits = [];
  const missing = [];
  for (const [slot] of Object.entries(SLOTS)) {
    const pick = PICKS[slot];
    // Slots without a chosen photo keep the hand-drawn illustration as their artwork.
    if (!pick) continue;
    const entry = manifest[slot]?.find((item) => item.title === pick);
    if (!entry) {
      missing.push(`${slot} (title not in candidates)`);
      continue;
    }
    encode(entry.file, slot);
    credits.push({
      slot,
      title: entry.title,
      licence: entry.licence,
      author: entry.artist || 'See Commons page',
      source: entry.page,
    });
  }
  writeFileSync(join(outDir, 'credits.json'), `${JSON.stringify(credits, null, 2)}\n`);
  const lines = [
    '# Food photograph credits',
    '',
    'Category photographs from Wikimedia Commons. They show the cuisine, not a specific',
    "restaurant's dish, and the interface labels them as category photographs.",
    '',
    '| File | Commons title | Licence | Author | Source |',
    '| --- | --- | --- | --- | --- |',
    ...credits.map(
      (c) =>
        `| \`${c.slot}.webp\` | ${c.title} | ${c.licence} | ${c.author} | [Commons](${c.source}) |`,
    ),
    '',
  ];
  writeFileSync(join(outDir, 'CREDITS.md'), lines.join('\n'));
  if (missing.length) {
    console.error('Missing picks:', missing.join(', '));
    process.exitCode = 1;
  }
}

if (process.argv[2] === 'candidates') await runCandidates();
else if (process.argv[2] === 'pick') await runPick();
else console.error('Usage: node scripts/fetch-food-photos.mjs candidates|pick');
