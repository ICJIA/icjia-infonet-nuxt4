#!/usr/bin/env node
// scripts/fetch-dap-splash.mjs
//
// Fetches `splash` base64 data URLs from researchhub5.icjia-api.cloud for every
// `source: "hub"` entry in src/data/dataAndPublications.json, resamples each
// image into responsive WebP thumbnails via Sharp, and writes:
//
//   public/_cms-img/dap/<id>-{400,800}.webp     — emitted files
//   src/data/dap-splash-manifest.json           — { id → { src, srcset, width, height } }
//
// The DAP page template reads the manifest at build time and renders the
// resamped thumb on each card. Mirrors the pattern legacy createHubImages.mjs
// used but pipes through Sharp instead of fs.writeFile of raw base64 (saves
// ~70-80% bytes vs the original JPEGs).
//
// Runs once at build time before the second `astro build`; safe to re-run.

import { mkdir, rm, writeFile, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, '..');

const DAP_JSON_PATH      = join(root, 'src/data/dataAndPublications.json');
const MANIFEST_PATH      = join(root, 'src/data/dap-splash-manifest.json');
const OUT_DIR_PUBLIC     = join(root, 'public/_cms-img/dap');
const OUT_DIR_DIST       = join(root, 'dist/_cms-img/dap');
const GRAPHQL_ENDPOINT   = 'https://researchhub5.icjia-api.cloud/graphql';
// 512 sits between the card's ~500px rendered width (sizes: "(min-width:
// 960px) 500px") and the 800w retina variant — without it, 1x desktop
// browsers pulled the 800w files (~430 KiB of over-delivery across the
// first screen of cards per Lighthouse).
const THUMB_WIDTHS       = [400, 512, 800];

const articles = JSON.parse(await readFile(DAP_JSON_PATH, 'utf8'));
const hubSlugs = articles.filter(a => a.source === 'hub').map(a => a.slug);
console.log(`DAP splash: ${hubSlugs.length} hub articles to fetch`);

const fetchedAt = new Date().toISOString();

// Fetch and validate BEFORE touching any existing output. This script used to
// rm-rf its output dirs first and exit 0 on HTTP errors — when the final build
// step ran against an already-populated dist/, a researchhub 500 at that moment
// deleted the images and still deployed HTML referencing them. Failing loudly
// keeps the previous (working) deploy live instead.
//
// fetch every published article and filter
// by slug locally (legacy createHubImages.mjs did the same).
const query = `query { articles(pagination: { limit: 999 }, sort: "date:desc", filters: { itemStatus: { eq: "published" } }) { _id: documentId slug splash } }`;
const res = await fetch(GRAPHQL_ENDPOINT, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ query }),
  signal: AbortSignal.timeout(30_000),
});
if (!res.ok) {
  console.error(`researchhub GraphQL ${res.status} — failing build; existing splash output left untouched`);
  process.exit(1);
}
const payload = await res.json();
if (payload?.errors?.length) {
  console.error('researchhub GraphQL errors — failing build:', JSON.stringify(payload.errors));
  process.exit(1);
}
const all = payload?.data?.articles;
if (!Array.isArray(all)) {
  console.error('researchhub GraphQL returned an unexpected shape (data.articles is not an array) — failing build');
  process.exit(1);
}
if (all.length >= 999) {
  console.warn('researchhub returned exactly the query limit (999) — results may be truncated; raise the limit');
}
const bySlug = new Map(all.map(a => [a.slug, a]));

// Reset output dirs (deterministic builds) — only after a validated fetch.
for (const d of [OUT_DIR_PUBLIC, OUT_DIR_DIST]) {
  if (existsSync(d)) await rm(d, { recursive: true, force: true });
}
await mkdir(OUT_DIR_PUBLIC, { recursive: true });

const manifest = { generatedAt: fetchedAt, items: {} };
let written = 0;
let skipped = 0;

for (const article of articles) {
  if (article.source !== 'hub') { skipped++; continue; }
  const hit = bySlug.get(article.slug);
  if (!hit || !hit.splash || !hit.splash.startsWith('data:image/')) {
    skipped++; continue;
  }
  const id = String(article._id);
  // The id becomes a filename under public/ and dist/. It comes from the
  // Research Hub API, so refuse anything that could escape the directory.
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
    console.warn(`DAP splash: skipping article with unsafe id ${JSON.stringify(id)}`);
    skipped++; continue;
  }

  // Decode data URL → Buffer
  const [, ext, b64] = hit.splash.match(/^data:image\/(\w+);base64,(.+)$/) ?? [];
  if (!b64) { skipped++; continue; }
  const buf = Buffer.from(b64, 'base64');

  // Generate WebP at each target width + collect manifest entry.
  const variants = [];
  for (const w of THUMB_WIDTHS) {
    const filename = `${id}-${w}.webp`;
    const outPath = join(OUT_DIR_PUBLIC, filename);
    const result = await sharp(buf)
      .resize({ width: w, withoutEnlargement: true, fit: 'cover' })
      .webp({ quality: 78, effort: 4 })
      .toBuffer({ resolveWithObject: true });
    await writeFile(outPath, result.data);
    variants.push({ w, h: result.info.height, file: filename });
  }

  // Default src = smallest; srcset enumerates all widths.
  const smallest = variants[0];
  manifest.items[id] = {
    src: `/_cms-img/dap/${smallest.file}`,
    srcset: variants.map(v => `/_cms-img/dap/${v.file} ${v.w}w`).join(', '),
    width: smallest.w,
    height: smallest.h,
  };
  written++;
}

await writeFile(MANIFEST_PATH, JSON.stringify(manifest, null, 2));

// Dual-write to dist/ if it exists (parallels build-og-image.mjs).
if (existsSync(join(root, 'dist'))) {
  await mkdir(OUT_DIR_DIST, { recursive: true });
  for (const id of Object.keys(manifest.items)) {
    for (const w of THUMB_WIDTHS) {
      const filename = `${id}-${w}.webp`;
      const src = join(OUT_DIR_PUBLIC, filename);
      const dst = join(OUT_DIR_DIST, filename);
      const data = await readFile(src);
      await writeFile(dst, data);
    }
  }
}

console.log(`DAP splash: ${written} written, ${skipped} skipped`);
