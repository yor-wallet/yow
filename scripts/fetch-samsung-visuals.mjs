/**
 * Builds the Samsung pack (data/catalogue/samsung-official-2026-12): for every Samsung phone the shop sells,
 * one official image per colour sold, taken from Samsung's own product finder (the public API behind
 * samsung.com/ae). Only the colours that exist as variants are fetched. The pack is kept apart from the
 * owner's photos (data/catalogue/doom-photos-2026-11): it comes from the manufacturer, not from the owner.
 *
 *   node scripts/fetch-samsung-visuals.mjs            # fetch, crop, write the pack, update catalogue.json
 *   node scripts/fetch-samsung-visuals.mjs --dry-run  # list what would be fetched
 *
 * The images are the manufacturer's own studio renders (phone seen from the back and the front). They are only
 * cropped to the product and laid on white: the device is never retouched, never enlarged, colours untouched.
 * Rights: these are Samsung's promotional images. Their commercial use on the shop must be covered by a reseller
 * agreement or the brand's image bank (the owner confirms it; see docs/PHOTOS.md). Idempotent: an existing
 * image or variant is left as it is.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

const PACK = path.resolve('data/catalogue/samsung-official-2026-12');
const DRY = process.argv.includes('--dry-run');
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';
const FINDER = (site, start) =>
  `https://searchapi.samsung.com/v6/front/b2c/product/finder/newhybris?siteCode=${site}&start=${start}&num=100&onlyFilterInfoYN=N&keySummaryYN=N&type=01010000&sort=newest`;

/** Pack model id (= product slug without the brand) → Samsung family, year and the colours sold (names as in the shop). */
const MODELS = {
  'galaxy-s23': { family: 'Galaxy S23', year: 2023, colors: ['Lavender', 'Cream', 'Green', 'Phantom Black'] },
  'galaxy-s23plus': { family: 'Galaxy S23+', name: 'Galaxy S23+', year: 2023, colors: ['Lavender', 'Cream', 'Green', 'Phantom Black'] },
  'galaxy-s23-ultra': { family: 'Galaxy S23 Ultra', year: 2023, colors: ['Lavender', 'Cream', 'Green', 'Phantom Black'] },
  'galaxy-s24': { family: 'Galaxy S24', year: 2024, colors: ['Marble Gray', 'Onyx Black', 'Cobalt Violet', 'Amber Yellow'] },
  'galaxy-s24plus': { family: 'Galaxy S24+', name: 'Galaxy S24+', year: 2024, colors: ['Marble Gray', 'Onyx Black', 'Cobalt Violet', 'Amber Yellow'] },
  'galaxy-s24-ultra': { family: 'Galaxy S24 Ultra', year: 2024, colors: ['Titanium Black', 'Titanium Gray', 'Titanium Violet', 'Titanium Yellow'] },
  'galaxy-s25': { family: 'Galaxy S25', year: 2025, colors: ['Navy', 'Icy Blue', 'Mint', 'Silver Shadow'] },
  'galaxy-s25plus': { family: 'Galaxy S25+', name: 'Galaxy S25+', year: 2025, colors: ['Navy', 'Icy Blue', 'Mint', 'Silver Shadow'] },
  'galaxy-s25-ultra': { family: 'Galaxy S25 Ultra', year: 2025, colors: ['Titanium Black', 'Titanium White Silver', 'Titanium Gray'] },
  'galaxy-s26': { family: 'Galaxy S26', year: 2026, colors: ['Sky Blue', 'Black', 'Cobalt Violet', 'White'] },
  'galaxy-s26plus': { family: 'Galaxy S26+', name: 'Galaxy S26+', year: 2026, colors: ['Sky Blue', 'Black', 'Cobalt Violet', 'White'] },
  'galaxy-s26-ultra': { family: 'Galaxy S26 Ultra', year: 2026, colors: ['Sky Blue', 'Black', 'White'] },
  'galaxy-z-fold5': { family: 'Galaxy Z Fold5', year: 2023, colors: ['Icy Blue', 'Cream', 'Phantom Black'] },
  'galaxy-z-fold6': { family: 'Galaxy Z Fold6', year: 2024, colors: ['Navy', 'Pink', 'Silver Shadow'] },
  'galaxy-z-fold7': { family: 'Galaxy Z Fold7', year: 2025, colors: ['Blue Shadow', 'Jet Black', 'Silver Shadow'] },
};

/** The shop's colour name → the names Samsung uses for it (after removing spaces and case). */
const ALIASES = { phantomblack: ['black'], cream: ['gold'] };
const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
const kebab = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const https = (u) => (u.startsWith('//') ? `https:${u}` : u);

async function getJson(url) {
  const res = await fetch(url, { headers: { 'user-agent': UA } });
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return res.json();
}

async function families() {
  const wanted = new Set(Object.values(MODELS).map((m) => m.family));
  const found = new Map();
  for (const site of ['ae', 'levant', 'in', 'us']) {
    for (const start of [1, 101, 201, 301]) {
      let list;
      try {
        list = (await getJson(FINDER(site, start))).response.resultData.productList;
      } catch {
        break;
      }
      if (!list?.length) break;
      for (const p of list) {
        const name = (p.fmyEngName ?? '').trim();
        if (wanted.has(name) && !found.has(name)) found.set(name, { site, product: p });
      }
    }
    if (found.size === wanted.size) break;
  }
  return found;
}

function colourImages(product) {
  const out = new Map();
  for (const m of product.modelList ?? []) {
    const chip = (m.fmyChipList ?? []).find((c) => c.fmyChipType === 'COLOR');
    const large = m.largeUrl;
    if (!chip?.fmyChipName || !large) continue;
    const key = norm(chip.fmyChipName);
    if (!out.has(key)) out.set(key, { samsungName: chip.fmyChipName, url: https(large) });
  }
  return out;
}

/** Bounding box of the product: opaque pixels, or (opaque images) pixels clearly darker than the white backdrop. */
async function productBox(buf) {
  const { data, info } = await sharp(buf).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width: w, height: h } = info;
  const scan = (isInk) => {
    let x0 = w, y0 = h, x1 = -1, y1 = -1;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        if (isInk(data[i], data[i + 1], data[i + 2], data[i + 3])) {
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
        }
      }
    }
    return x1 < 0 ? null : { left: x0, top: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 };
  };
  const byAlpha = scan((_r, _g, _b, a) => a > 12);
  const transparent = byAlpha && (byAlpha.width < w * 0.98 || byAlpha.height < h * 0.98);
  return transparent ? byAlpha : (scan((r, g, b) => Math.min(r, g, b) < 244) ?? { left: 0, top: 0, width: w, height: h });
}

async function render(url) {
  const res = await fetch(`${url}?wid=1800&fmt=png-alpha`, { headers: { 'user-agent': UA } });
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  const src = Buffer.from(await res.arrayBuffer());
  const box = await productBox(src);
  const crop = await sharp(src).extract(box).toBuffer();
  const pad = Math.round(Math.max(box.width, box.height) * 0.07);
  const side = Math.max(box.width, box.height) + pad * 2;
  const canvas = await sharp({ create: { width: side, height: side, channels: 3, background: '#ffffff' } })
    .composite([{ input: await sharp(crop).flatten({ background: '#ffffff' }).toBuffer(), left: Math.round((side - box.width) / 2), top: Math.round((side - box.height) / 2) }])
    .png()
    .toBuffer();
  // Never enlarged; at most 1000 px, the build then serves 960 / 480 px copies.
  return sharp(canvas).resize({ width: Math.min(1000, side), withoutEnlargement: true }).webp({ quality: 90 }).toBuffer();
}

const SKELETON = {
  title: 'DOOM — Images officielles Samsung (samsung.com/ae)',
  verified_on: new Date().toISOString().slice(0, 10),
  sources: {},
  image_format: { webp: { max_width: 1000, note: "Images officielles du fabricant : recadrage sur le produit et fond blanc uniquement (aucune retouche, jamais agrandies)." } },
  models: [],
};
const doc = await fs.readFile(path.join(PACK, 'catalogue.json'), 'utf8').then(
  (raw) => JSON.parse(raw.replace(/^﻿/, '')),
  () => structuredClone(SKELETON),
);
const byId = new Map(doc.models.map((m) => [m.id, m]));
const fams = await families();
let added = 0;
let skipped = 0;

for (const [id, def] of Object.entries(MODELS)) {
  const fam = fams.get(def.family);
  if (!fam) {
    console.log(`! ${def.family}: not found on Samsung's finder`);
    continue;
  }
  const images = colourImages(fam.product);
  let model = byId.get(id);
  if (!model) {
    model = {
      id,
      name: def.name ?? def.family,
      year: def.year,
      storage_fr: [],
      to_verify: `Images officielles Samsung (samsung.com/ae), une par finition vendue ; capacités, prix et stock à saisir. Droits d'usage commercial à confirmer.`,
      variants: [],
    };
    byId.set(id, model);
    doc.models.push(model);
  }
  for (const color of def.colors) {
    const variantId = `${id}-${kebab(color)}`;
    const key = [norm(color), ...(ALIASES[norm(color)] ?? [])].find((k) => images.has(k));
    const hit = key ? images.get(key) : undefined;
    if (!hit) {
      console.log(`! ${def.family} / ${color}: no Samsung image (Samsung lists: ${[...images.values()].map((i) => i.samsungName).join(', ')})`);
      continue;
    }
    const rel = `images/webp/${id}/${variantId}.webp`;
    const file = path.join(PACK, rel);
    const exists = await fs.stat(file).then(() => true, () => false);
    if (exists || model.variants.some((v) => v.id === variantId)) {
      skipped++;
      if (!model.variants.some((v) => v.id === variantId)) model.variants.push({ id: variantId, color_en: color, webp: rel });
      continue;
    }
    console.log(`+ ${def.family} / ${color}  ← ${hit.samsungName}  ${hit.url.split('/').pop()}`);
    if (DRY) continue;
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, await render(hit.url));
    model.variants.push({ id: variantId, color_en: color, webp: rel });
    added++;
  }
}

if (!DRY) {
  doc.sources = { ...(doc.sources ?? {}), models_and_colors: 'https://www.samsung.com/ae/smartphones/' };
  await fs.writeFile(path.join(PACK, 'catalogue.json'), `${JSON.stringify(doc, null, 2)}\n`);
}
console.log(`[samsung] ${DRY ? 'dry run: ' : ''}${added} images added, ${skipped} already there`);
