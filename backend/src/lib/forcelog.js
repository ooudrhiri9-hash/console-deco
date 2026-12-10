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

/** Fits Forcelog's field limits: single line, max characters. */
const cut = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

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
  .map((o) => String(o.label.fr).replace(/\s*×\s*/g, '×').trim());

const DETAILS = ['all', 'size', 'none'];

/**
 * PRODUCT_NATURE (max 100) — what the packer and the driver read:
 * « Totem 120×80 cm, Caisse américaine, Doré ».
 * Too long (several items): name + size, then names only. `most` caps the
 * detail ('size' / 'none') when the label has no room left.
 */
export function productNature(order, most = 'all') {
  const items = order.items || [];
  const line = (i, detail) => {
    const labels = optionLabels(i);
    const shown = detail === 'all' ? labels : detail === 'size' ? labels.slice(0, 1) : [];
    return `${i.name?.fr || i.id}${shown.length ? ` ${shown.join(', ')}` : ''}${i.qty > 1 ? ` x${i.qty}` : ''}`;
  };
  for (const detail of DETAILS.slice(DETAILS.indexOf(most))) {
    const text = cut(items.map((i) => line(i, detail)).join(' + '), 1000);
    if (text && text.length <= 100) return text;
  }
  return cut(items.map((i) => line(i, 'none')).join(' + ') || 'Mobilier & décoration', 100);
}

/**
 * ADDRESS (max 100) — the driver reads this line, not always the comment.
 * Customers often put the building / floor / landmark in the notes
 * (CMD-KGF4TH, 2026-12-09), so the notes are added when both fit.
 */
export function deliveryAddress(c = {}, { withNotes = true } = {}) {
  const address = cut(c.address || c.city, 100);
  if (!withNotes) return address;
  const notes = cut(c.notes, 100);
  if (!notes || address.toLowerCase().includes(notes.toLowerCase())) return address;
  const both = `${address}, ${notes}`;
  if (both.length <= 100) return both;
  // Too long: building / floor first, the street or quartier (also in CITY)
  // shortened at a word boundary.
  const flipped = `${notes}, ${address}`;
  return flipped.slice(0, 101).replace(/\s+\S*$/, '').replace(/[\s,]+$/, '');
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
 * address without the notes.
 */
export function labelText(order) {
  const c = order.customer || {};
  let last = null;
  for (const withNotes of [true, false]) {
    const address = deliveryAddress(c, { withNotes });
    for (const most of DETAILS) {
      const nature = productNature(order, most);
      last = { address, nature };
      if (labelLines('- ', address) + labelLines('- Nature de produit: ', nature) <= LABEL_LINES) return last;
    }
  }
  return last;
}

/** The AddParcel fields for an order. `city` overrides the customer's spelling. */
export function parcelFields(order, { city } = {}) {
  const c = order.customer || {};
  const label = labelText(order);
  const fields = {
    ORDER_NUM: cut(order.reference, 20),
    RECEIVER: cut(c.name, 50),
    PHONE: cut(moroccanPhone(c.phone) || c.phone, 14),
    CITY: cut(city || c.city, 50),
    ADDRESS: label.address,
    PRODUCT_NATURE: label.nature,
    COD: Math.max(0, Math.round(Number(order.total) || 0)),
    CAN_OPEN: Number(config().canOpen),
    // Maison Déco ships furniture (consoles, tables) and canvases: always fragile.
    FRAGILE: 1,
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

/**
 * Best guess for an order: the exact city; for a city split in quartiers
 * (« Casablanca - Maarif »), the quartier named in the address, else
 * « Autre Quartier - <ville> ».
 */
export async function suggestCity(customer = {}) {
  const list = await forcelogCities();
  const ALIAS = { casa: 'casablanca', 'dar el beida': 'casablanca', 'dar bouazza': 'dar bouazza', fez: 'fes', tangier: 'tanger', 'sale el jadida': 'sale el jadida' };
  const typed = norm(customer.city);
  const city = ALIAS[typed] || typed;
  const text = ` ${norm(`${customer.address} ${customer.city}`)} `;
  if (!city) return null;
  const exact = list.find((c) => norm(c.name) === city);
  const quarters = list.filter((c) => norm(c.name).startsWith(`${city} `));
  if (quarters.length) {
    const hit = quarters
      .map((c) => ({ c, q: norm(c.name).slice(city.length).trim() }))
      .filter(({ q }) => q && text.includes(` ${q} `))
      .sort((a, b) => b.q.length - a.q.length)[0];
    if (hit) return hit.c;
    // « Casablanca - Maarif » typed as the city itself
  }
  const quarterAsCity = list.find((c) => norm(c.name).endsWith(` ${city}`) && /^.+ - /.test(c.name)
    && !/autre quartier/i.test(c.name) && !/damane/i.test(c.name));
  if (exact) return exact;
  const other = list.find((c) => norm(c.name) === `autre quartier ${city}`);
  if (other) return other;
  return quarterAsCity || null;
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
