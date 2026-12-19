/**
 * Forcelog (delivery company) — https://api.forcelog.ma
 *
 * 1. « Envoyer à Forcelog » in /admin/commandes creates the parcel from a
 *    confirmed order (POST /customer/Parcels/AddParcel) and stores the
 *    tracking number on the order (`order.forcelog`).
 * 2. The label PDF (100x100) is fetched on demand (GET Parcels/GetParcelLabel).
 * 3. Forcelog calls POST /api/webhooks/forcelog on every parcel change; the
 *    body is signed with HMAC-SHA256 (header X-Forcelog-Signature: sha256=…).
 *
 * Switched off until FORCELOG_API_KEY is set (customer.forcelog.ma → API →
 * « générer une nouvelle clé API »). The webhook needs FORCELOG_WEBHOOK_SECRET
 * (customer.forcelog.ma → Webhook → « Générer un nouveau secret »).
 */
import crypto from 'node:crypto';
import { env } from '../env.js';
import { moroccanPhone } from './order.js';

const BASE = 'https://api.forcelog.ma';

const config = () => ({
  key: env('FORCELOG_API_KEY'),
  secret: env('FORCELOG_WEBHOOK_SECRET'),
  // « Le client peut ouvrir le colis avant de payer » — Forcelog's default is 1.
  canOpen: env('FORCELOG_CAN_OPEN', '1') === '0' ? '0' : '1',
});

export const forcelogEnabled = () => Boolean(config().key);
export const forcelogWebhookEnabled = () => Boolean(config().secret);

/**
 * Forcelog's « max chars » are bytes: « é » and « × » count for 2, « — » for 3.
 * CMD-ZKD9W8 (2026-12-15) was refused with 95 characters = 103 bytes, then
 * again with 99 bytes: it held two « & », probably stored as « &amp; ». So
 * « & » is written « et » (plain) and quotes, < and > count for 6 (« &#039; »).
 */
const size = (text) => Buffer.byteLength(text.replace(/["'<>]/g, '&#039;'), 'utf8');
const plain = (v) => String(v ?? '').replace(/\s*&\s*/g, ' et ');

/** The start of the text that fits in `max` bytes, never half a character. */
const fit = (text, max) => {
  let out = '';
  let used = 0;
  for (const ch of text) {
    used += size(ch);
    if (used > max) break;
    out += ch;
  }
  return out;
};

/** Fits Forcelog's field limits: single line, max bytes. */
const cut = (v, max) => fit(String(v ?? '').replace(/\s+/g, ' ').trim(), max).trim();

/**
 * The chosen options of a line, as shown to the customer: size first, then
 * framing and frame colour (« 120×80 cm, Caisse américaine, Doré »).
 * A size that only served as the price basis of a custom size is skipped —
 * the « Sur mesure » label carries the real dimensions.
 */
const isSize = (o) => (o.id === 'sur-mesure' || o.id === 'dimensions' ? 1 : 0);
// Faux cadre : pas de moulure. Les commandes passées avant le 2026-12-03
// portaient quand même une couleur de cadre : elle ne va pas sur l'étiquette.
const bareCanvas = (item) => (item.options || []).some((o) => o.id === 'encadrement' && o.valueId === 'faux-cadre');
const optionLabels = (item) => (item.options || [])
  .filter((o) => !o.basisForCustom && o.label?.fr)
  .filter((o) => !(o.id === 'cadre' && bareCanvas(item)))
  .sort((a, b) => isSize(b) - isSize(a))
  // « Cadre caisse américaine » sur le site ; le mot « Cadre » ne va pas sur
  // l'étiquette, où chaque ligne de trop pousse le montant hors de la zone.
  .map((o) => String(o.label.fr).replace(/^Cadre (caisse américaine)$/i, 'Caisse américaine').replace(/\s*×\s*/g, '×').trim());

// 'compact': the size without spaces or unit (« 80x120 »), before giving it up.
const DETAILS = ['all', 'size', 'compact', 'none'];

/**
 * PRODUCT_NATURE (max 100 bytes) — what the packer and the driver read:
 * « Totem 120×80 cm, Caisse américaine, Doré ».
 * Too long (several items): name + size, then names only. `most` caps the
 * detail ('size' / 'compact' / 'none') when the label has no room left.
 */
export function productNature(order, most = 'all', max = 100) {
  const items = order.items || [];
  const line = (i, detail) => {
    const labels = optionLabels(i);
    const short = labels.slice(0, 1).map((l) => l.replace(/×/g, 'x').replace(/\s*cm$/i, ''));
    const shown = { all: labels, size: labels.slice(0, 1), compact: short, none: [] }[detail];
    // A plain hyphen: the long dash of the names costs 3 of the 100 bytes.
    const name = plain(i.name?.fr || i.id).replace(/[–—]/g, '-');
    return `${name}${shown.length ? ` ${shown.join(', ')}` : ''}${i.qty > 1 ? ` x${i.qty}` : ''}`;
  };
  for (const detail of DETAILS.slice(DETAILS.indexOf(most))) {
    const text = cut(items.map((i) => line(i, detail)).join(' + '), 1000);
    if (text && size(text) <= max) return text;
  }
  return cut(items.map((i) => line(i, 'none')).join(' + ') || 'Mobilier et décoration', max);
}

/**
 * ADDRESS (max 100 bytes) — the driver reads this line, not always the comment.
 * Customers often put the building / floor / landmark in the notes
 * (CMD-KGF4TH, 2026-12-09), so the notes are added when both fit.
 */
export function deliveryAddress(c = {}, { withNotes = true } = {}) {
  const address = cut(plain(c.address || c.city), 100);
  if (!withNotes) return address;
  const notes = cut(plain(c.notes), 100);
  if (!notes || address.toLowerCase().includes(notes.toLowerCase())) return address;
  const both = `${address}, ${notes}`;
  if (size(both) <= 100) return both;
  // Too long: building / floor first, the street or quartier (also in CITY)
  // shortened at a word boundary.
  const flipped = `${notes}, ${address}`;
  const kept = fit(flipped, 100);
  const wordEnds = /\s/.test(flipped[kept.length] || ' ');
  return (wordEnds ? kept : kept.replace(/\s+\S*$/, '')).replace(/[\s,]+$/, '');
}

/*
 * The label (100×100 mm, printed by Forcelog) has a fixed height and the
 * recipient block grows with the text: too long and the amount to collect
 * (CRBT) slides under the black footer — CMD-KGF4TH, 2026-12-10: address 2 +
 * comment 3 + product 2 = 7 lines, price half hidden. So no COMMENT (the
 * notes go into the address) and address + product stay within LABEL_LINES,
 * measured at ~30 characters per line of the right-hand column.
 */
const LABEL_LINES = 6;
const CHARS_PER_LINE = 30;
const labelLines = (prefix, text) => Math.ceil((prefix.length + text.length) / CHARS_PER_LINE);

/**
 * The richest address + product pair that fits the label: notes in the
 * address first (the driver needs them), then less product detail, then the
 * address without the notes. `prefix` opens the product line (tickets 1/2, 2/2).
 */
export function labelText(order, prefix = '') {
  const c = order.customer || {};
  let last = null;
  for (const withNotes of [true, false]) {
    const address = deliveryAddress(c, { withNotes });
    for (const most of DETAILS) {
      const nature = prefix + productNature(order, most, 100 - prefix.length);
      last = { address, nature };
      if (labelLines('- ', address) + labelLines('- Nature de produit: ', nature) <= LABEL_LINES) return last;
    }
  }
  return last;
}

/**
 * The AddParcel fields for an order. `city` overrides the customer's spelling.
 * `ticket` { number, of, cod }: one of several parcels for the same order
 * (lib/parcels.js) — the driver reads that they go together, and the full price.
 */
export function parcelFields(order, { city, ticket } = {}) {
  const c = order.customer || {};
  const total = Math.max(0, Math.round(Number(order.total) || 0));
  // Several orders in one parcel (lib/parcels.js): the packer reads how many.
  const several = order.grouped > 1 ? `${order.grouped} commandes - ` : '';
  const label = labelText(order, several + (ticket ? `Ticket ${ticket.number}/${ticket.of} (total ${total} DH) - ` : ''));
  const fields = {
    ORDER_NUM: ticket ? `${cut(order.reference, 17)}-${ticket.number}` : cut(order.reference, 20),
    RECEIVER: cut(plain(c.name), 50),
    PHONE: cut(moroccanPhone(c.phone) || c.phone, 14),
    CITY: cut(city || c.city, 50),
    ADDRESS: label.address,
    PRODUCT_NATURE: label.nature,
    COD: ticket ? ticket.cod : total,
    CAN_OPEN: Number(config().canOpen),
    // « Colis fragile » costs 5 DH per parcel at Forcelog: the owner chose
    // not to pay it (2026-12-10).
    FRAGILE: 0,
  };
  return fields;
}

async function call(path, { method = 'GET', query, json } = {}) {
  const url = new URL(path, BASE);
  for (const [k, v] of Object.entries(query || {})) url.searchParams.set(k, v);
  const res = await fetch(url, {
    method,
    headers: {
      'X-API-Key': config().key,
      Accept: 'application/json',
      ...(json ? { 'Content-Type': 'application/json' } : {}),
    },
    // Forcelog reads JSON only, lookups included (GetParcel/GetParcelLabel
    // with ?Code= answer « Parcel code Not Found »). A form-encoded body is answered « These
    // fields must not be empty: Receiver, Phone, City, Address » (2026-12-09).
    body: json ? JSON.stringify(json) : undefined,
    signal: AbortSignal.timeout(20_000),
  });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { /* not JSON: reported below */ }
  if (!data) throw new Error(`Réponse inattendue de Forcelog (HTTP ${res.status}) : ${cut(text, 160)}`);
  return { http: res.status, data };
}

/**
 * The operation's { RESULT, MESSAGE } block ("ADD-PARCEL", "GET-PARCEL"…).
 * Every answer also starts with an "AUTH" block that says SUCCESS as soon as
 * the key is valid — skipped, or a refused parcel would look accepted.
 * A failed AUTH is returned as is.
 */
function resultOf(data) {
  if (data?.RESULT) return data;
  const entries = Object.entries(data || {}).filter(([, v]) => v && typeof v === 'object' && v.RESULT);
  const op = entries.find(([k]) => k !== 'AUTH');
  if (op) return op[1];
  return entries.find(([k]) => k === 'AUTH')?.[1] || null;
}

/**
 * Creates the parcel. Returns { trackingNumber } or throws with Forcelog's
 * own message (shown to the shop owner as is).
 */
export async function addParcel(order, options) {
  if (!forcelogEnabled()) throw new Error('Forcelog n’est pas configuré sur le serveur (FORCELOG_API_KEY manquant).');
  const fields = parcelFields(order, options);
  fields.CITY = (await resolveCity(fields.CITY))?.code || fields.CITY;
  const { data } = await call('/customer/Parcels/AddParcel', { method: 'POST', json: fields });
  const r = resultOf(data);
  const tracking = r?.['NEW-PARCEL']?.TRACKING_NUMBER;
  if (r?.RESULT !== 'SUCCESS' || !tracking) {
    throw new Error(`Forcelog : ${r?.MESSAGE || cut(JSON.stringify(data), 200)}`);
  }
  return { trackingNumber: String(tracking), cityName: r['NEW-PARCEL'].CITY_NAME || '' };
}

/** The pickup request fields, from the shop settings (`settings.pickup`). */
export function pickupFields(pickup = {}, { comment = '', stickers = true } = {}) {
  return {
    PHONE: cut(moroccanPhone(pickup.phone) || pickup.phone, 14),
    CITY: cut(pickup.city, 50),
    ADDRESS: cut(pickup.address, 100),
    COMMENT: cut(comment, 100),
    // « Avez-vous des stickers ? » : the labels are already printed and stuck on.
    STICKERS: Boolean(stickers),
  };
}

/**
 * Asks Forcelog to come and collect the parcels waiting at the pickup address
 * (« Demander un ramassage »): parcels created by the API stay « Nouveau colis »
 * until then. Books a real courier visit.
 */
export async function createPickup(pickup, options) {
  if (!forcelogEnabled()) throw new Error('Forcelog n’est pas configuré sur le serveur.');
  const fields = pickupFields(pickup, options);
  if (!fields.PHONE || !fields.CITY || !fields.ADDRESS) {
    throw new Error('Adresse de ramassage incomplète : renseignez-la dans Réglages.');
  }
  fields.CITY = (await resolveCity(fields.CITY))?.code || fields.CITY;
  const { data } = await call('/customer/Pickups/CreateRequest', { method: 'POST', json: fields });
  const r = resultOf(data);
  if (r?.RESULT !== 'SUCCESS') throw new Error(`Forcelog : ${r?.MESSAGE || cut(JSON.stringify(data), 200)}`);
  return { message: r.MESSAGE || '' };
}

/**
 * Deletes a parcel Forcelog has not picked up yet. Forcelog has no « edit
 * parcel » (no Update/Edit endpoint, nothing in its UI): changing a parcel =
 * delete + send again, which gives a new tracking number. Note the uppercase
 * CODE: DeleteParcel ignores « Code » (2026-12-10).
 */
export async function deleteParcel(code) {
  if (!forcelogEnabled()) throw new Error('Forcelog n’est pas configuré sur le serveur.');
  const { data } = await call('/customer/Parcels/DeleteParcel', { method: 'POST', json: { CODE: code } });
  const r = resultOf(data);
  if (r?.RESULT !== 'SUCCESS') throw new Error(`Forcelog : ${r?.MESSAGE || cut(JSON.stringify(data), 200)}`);
}

/** The 100x100 label as base64 PDF. */
export async function parcelLabel(code) {
  if (!forcelogEnabled()) throw new Error('Forcelog n’est pas configuré sur le serveur.');
  const { data } = await call('/customer/Parcels/GetParcelLabel', { method: 'POST', json: { Code: code } });
  const find = (o) => {
    if (!o || typeof o !== 'object') return '';
    if (typeof o.FILE_BASE64 === 'string') return o.FILE_BASE64;
    for (const v of Object.values(o)) { const f = find(v); if (f) return f; }
    return '';
  };
  const pdf = find(data);
  if (!pdf) throw new Error(`Forcelog : ${resultOf(data)?.MESSAGE || 'étiquette indisponible'}`);
  return pdf.replace(/^data:application\/pdf;base64,/, '');
}

/**
 * The parcel's real status, read from Forcelog with our API key.
 * Used to check a webhook when no secret is configured: the payload is only a
 * hint, the status comes from here. Returns null when Forcelog does not know
 * the parcel.
 */
export async function parcelStatus(code) {
  if (!forcelogEnabled()) return null;
  const { data } = await call('/customer/Parcels/GetParcel', { method: 'POST', json: { Code: code } });
  const r = resultOf(data);
  if (r?.RESULT !== 'SUCCESS') return null;
  const find = (o) => {
    if (!o || typeof o !== 'object') return null;
    if (typeof o.STATUS_CODE === 'string' || typeof o.STATUS === 'string') return o;
    for (const v of Object.values(o)) { const f = find(v); if (f) return f; }
    return null;
  };
  const p = find(r);
  if (!p) return null;
  return {
    status: String(p.STATUS_CODE || p.STATUS || ''),
    secondary: String(p.SECONDARY_STATUS_CODE || p.SECONDARY_STATUS || ''),
    label: String(p.STATUS || ''),
  };
}

/* ---------- Cities: Forcelog's own list (580+, Casablanca split by quartier) ---------- */

const norm = (v) => String(v ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

let citiesCache = { at: 0, list: [] };

/** [{ code, name }], cached 12 h. */
export async function forcelogCities() {
  if (citiesCache.list.length && Date.now() - citiesCache.at < 12 * 3600_000) return citiesCache.list;
  const { data } = await call('/customer/Cities');
  const raw = data?.Cities || {};
  const list = Object.values(raw)
    .filter((c) => c?.CODE && c?.NAME)
    .map((c) => ({ code: String(c.CODE), name: String(c.NAME).trim() }));
  if (list.length) citiesCache = { at: Date.now(), list };
  return list;
}

/** A city typed in the admin box (name or code) → { code, name } when Forcelog knows it. */
export async function resolveCity(input) {
  const n = norm(input);
  if (!n) return null;
  const list = await forcelogCities().catch(() => []);
  return list.find((c) => norm(c.code) === n) || list.find((c) => norm(c.name) === n) || null;
}

/** Edit distance, for typos in a typed city (« Mihammedia », « Temera »). */
function distance(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i += 1) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const keep = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = keep;
    }
  }
  return row[b.length];
}

const compact = (v) => norm(v).replace(/ /g, '');
const hasWords = (text, words) => ` ${text} `.includes(` ${words} `);

/** Typed spellings Forcelog does not know, mapped to its own name. */
const ALIAS = {
  casa: 'casablanca', 'dar el beida': 'casablanca', fez: 'fes', tangier: 'tanger',
  // Forcelog has no « Dar Bouazza » (only Damane Cash points): its zone is the
  // Route d'Azemmour quartier of Casablanca.
  'dar bouazza': 'casablanca - route d azemmour', darbouazza: 'casablanca - route d azemmour',
};
/** Towns next to Casablanca that Forcelog lists as cities of their own. */
const CASA_TOWNS = ['bouskoura', 'nouaceur', 'mohammedia', 'dar bouazza', 'darbouazza', 'tit mellil', 'mediouna', 'ain harrouda'];
/** Words too common to identify a quartier on their own. */
const GENERIC = new Set(['sidi', 'hay', 'derb', 'el', 'al', 'd', 'de', 'des', 'du', 'la', 'le', 'les', 'route', 'val', 'ain', 'bab', 'ben', 'ibn', 'oulad', 'ouled']);

/**
 * Best guess for an order (pre-fills the admin's Forcelog city box; the admin
 * still checks it):
 * 1. the typed city, exactly, as an alias, or with a typo (« Temera »);
 * 2. a city split in quartiers (Casablanca): the quartier named in the
 *    address — a distinctive word is enough (« bernoussi », « hopitaux ») —,
 *    else a neighbouring town Forcelog lists apart (Bouskoura…), else
 *    « Autre Quartier - <ville> »;
 * 3. a quartier typed as the city (« Maarif »);
 * 4. else a Forcelog city written in the city box or the address
 *    (« … ouled mtaa temara », « WL Agadir »).
 */
export async function suggestCity(customer = {}, list) {
  const cities = list || await forcelogCities();
  // First spelling wins: Forcelog lists some cities twice (« Rabat » RBT, « RABAT » RBTVIL).
  const byNorm = new Map();
  const byCompact = new Map();
  for (const c of cities) {
    if (!byNorm.has(norm(c.name))) byNorm.set(norm(c.name), c);
    if (!byCompact.has(compact(c.name))) byCompact.set(compact(c.name), c);
  }
  const tops = cities.filter((c) => !/ - /.test(c.name) && !/damane/i.test(c.name));
  const text = norm(`${customer.address} ${customer.city}`);
  const typed = norm(customer.city);
  if (!typed && !text) return null;

  // 1. The typed city.
  let city = norm(ALIAS[typed] || ALIAS[compact(customer.city)] || typed);
  if (byNorm.has(city) && !/ - /.test(byNorm.get(city).name)) return byNorm.get(city);
  if (byNorm.has(city)) return byNorm.get(city); // alias to a quartier
  if (byCompact.has(compact(city))) return byCompact.get(compact(city));
  if (city.length >= 5) {
    const close = tops
      .map((c) => ({ c, d: distance(compact(city), compact(c.name)) }))
      .filter(({ d }) => d <= (city.length >= 8 ? 2 : 1))
      .sort((a, b) => a.d - b.d)[0];
    if (close) city = norm(close.c.name);
  }
  if (!cities.some((c) => norm(c.name) === city || norm(c.name).startsWith(`${city} `))) {
    // The city box holds something else (« Casablanca, bouskoura »): its first known city.
    const first = tops.map((c) => norm(c.name)).filter((n) => n.length >= 4 && hasWords(typed, n))
      .sort((a, b) => typed.indexOf(a) - typed.indexOf(b))[0];
    if (first) city = ALIAS[first] && !ALIAS[first].includes(' - ') ? ALIAS[first] : first;
  }

  // 2. A city split in quartiers.
  const quarters = cities.filter((c) => norm(c.name).startsWith(`${city} `) && / - /.test(c.name));
  if (quarters.length) {
    const hit = quarters
      .map((c) => {
        const q = norm(c.name).slice(city.length).trim();
        const words = q.split(' ').filter((w) => w.length >= 5 && !GENERIC.has(w));
        const full = hasWords(text, q);
        const partial = words.length > 0 && words.every((w) => hasWords(text, w));
        return { c, score: full ? 2 + q.length / 100 : partial ? 1 + q.length / 100 : 0 };
      })
      .filter((h) => h.score > 0)
      .sort((a, b) => b.score - a.score)[0];
    if (hit && !/autre quartier/i.test(hit.c.name)) return hit.c;
    if (city === 'casablanca') {
      const town = CASA_TOWNS.find((t) => hasWords(text, t));
      if (town) return byNorm.get(norm(ALIAS[town] || town)) || byNorm.get(`autre quartier ${city}`) || null;
    }
    return byNorm.get(`autre quartier ${city}`) || byNorm.get(city) || null;
  }
  if (byNorm.has(city)) return byNorm.get(city);

  // 3. A quartier typed as the city (« Maarif » → « Casablanca - Maarif »).
  const asQuarter = cities.find((c) => / - /.test(c.name) && !/autre quartier|damane/i.test(c.name)
    && typed && norm(c.name).endsWith(` ${typed}`));
  if (asQuarter) return asQuarter;

  // 4. A Forcelog city named somewhere in the city box or the address.
  const named = tops
    .filter((c) => norm(c.name).length >= 4 && hasWords(text, norm(c.name)))
    .sort((a, b) => b.name.length - a.name.length)[0];
  if (named) return named;
  return null;
}

/** HMAC-SHA256 of the raw body with the webhook secret, compared in constant time. */
export function validForcelogSignature(rawBody, header) {
  const { secret } = config();
  if (!secret || !rawBody || !String(header || '').startsWith('sha256=')) return false;
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  const given = String(header).slice(7).trim().toLowerCase();
  return given.length === expected.length
    && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}

/** Parcel statuses that mean « problème » (refused, returned, cancelled). */
export const isProblemStatus = (s) => /RETURN|REFUS|CANCEL|ANNUL|LOST|PERDU/i.test(String(s || ''));
export const isDeliveredStatus = (s) => /^DELIVERED$|^LIVRE/i.test(String(s || ''));
