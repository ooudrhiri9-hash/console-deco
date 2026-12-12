/**
 * « Caisse américaine » → « Cadre caisse américaine » dans la base (choix,
 * descriptions, catégories). Les commandes passées ne changent pas.
 *   node scripts/rename-caisse.mjs            # simulation
 *   node scripts/rename-caisse.mjs --apply    # sauvegarde puis écrit
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { connectStore, store } from '../src/store/index.js';

const ren = (s) => s
  .replaceAll('Couleur du cadre (caisse américaine)', 'Couleur du cadre caisse américaine')
  .replace(/(?<!adre )Caisse américaine/g, 'Cadre caisse américaine')
  .replace(/(?<!adre )caisse américaine/g, 'cadre caisse américaine');
const deep = (v) => (typeof v === 'string' ? ren(v)
  : Array.isArray(v) ? v.map(deep)
    : v && Object.getPrototypeOf(v) === Object.prototype ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deep(x)])) : v);
const patchOf = (doc) => Object.fromEntries(Object.entries(doc)
  .map(([k, v]) => [k, deep(v)]).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(doc[k])));

await connectStore();
const [products, categories] = [await store.products.all(), await store.categories.all()];
const jobs = [
  ...products.map((d) => ['products', d.slug, patchOf(d)]),
  ...categories.map((d) => ['categories', d.id, patchOf(d)]),
].filter(([, , p]) => Object.keys(p).length);
const fields = {};
for (const [c, , p] of jobs) for (const k of Object.keys(p)) fields[`${c}.${k}`] = (fields[`${c}.${k}`] || 0) + 1;
console.log(`${store.label || store.kind} : ${products.length} pièces, ${categories.length} familles ; à modifier`, fields);
if (process.argv.includes('--apply')) {
  const file = path.join(os.homedir(), `catalogue-avant-cadre-caisse-${Date.now()}.json`);
  await fs.writeFile(file, JSON.stringify({ products, categories }), { mode: 0o600 });
  console.log('sauvegarde', file);
  for (const [c, key, p] of jobs) await store[c].update(key, p);
  console.log(`${jobs.length} fiches modifiées`);
}
process.exit(0);
