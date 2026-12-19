import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deliveryAddress, labelText, parcelFields, pickupFields, productNature } from '../src/lib/forcelog.js';

test('address alone when there are no notes', () => {
  assert.equal(deliveryAddress({ address: 'Rue 12, Maarif', city: 'Casa' }), 'Rue 12, Maarif');
});

test('notes added to the address when both fit in 100', () => {
  assert.equal(
    deliveryAddress({ address: 'Résidence Al Amal', notes: 'Imm. 4, étage 2, appt 6' }),
    'Résidence Al Amal, Imm. 4, étage 2, appt 6',
  );
});

test('too long: landmark first, cut at a word boundary, max 100 (CMD-KGF4TH)', () => {
  const a = deliveryAddress({
    address: 'Quartier bachkou residence portes californie',
    notes: 'À côté de carrefour Bachkou immeuble Nassim étage 3 appt 8',
  });
  assert.ok(a.length <= 100, a);
  assert.ok(a.startsWith('À côté de carrefour Bachkou immeuble Nassim étage 3 appt 8, Quartier bachkou'), a);
  assert.ok(!/[\s,]$/.test(a));
});

test('notes already inside the address are not repeated', () => {
  assert.equal(deliveryAddress({ address: 'Imm. Nassim étage 3', notes: 'étage 3' }), 'Imm. Nassim étage 3');
});

test('parcel fields: notes in the address, no COMMENT (it pushed the price off the label)', () => {
  const f = parcelFields({
    reference: 'CMD-X', total: 260,
    customer: { name: 'A', phone: '0612345678', city: 'Casablanca - Maarif', address: 'Rue 1', notes: 'Imm. 2' },
    items: [],
  });
  assert.equal(f.ADDRESS, 'Rue 1, Imm. 2');
  assert.equal('COMMENT' in f, false);
  assert.equal(f.CITY, 'Casablanca - Maarif');
});

const opt = (id, fr, more = {}) => ({ id, name: { fr: id }, label: { fr }, ...more });

test('product nature: size, framing and frame colour (CMD-KGF4TH)', () => {
  const order = { items: [{ id: 'TAB-002', qty: 1, name: { fr: 'L’Herbier des pierres' },
    options: [opt('dimensions', '120 × 80 cm'), opt('encadrement', 'Caisse américaine'), opt('cadre', 'Bois naturel')] }] };
  assert.equal(productNature(order), 'L’Herbier des pierres 120×80 cm, Caisse américaine, Bois naturel');
});

test('product nature: custom size shows the real size, not the price basis', () => {
  const order = { items: [{ id: 'PP-1', qty: 2, name: { fr: 'Dunes de lin' },
    options: [opt('dimensions', '50 × 70 cm', { basisForCustom: true }), opt('support', 'Autocollant lisse mat'), opt('sur-mesure', '320 × 260 cm')] }] };
  assert.equal(productNature(order), 'Dunes de lin 320×260 cm, Autocollant lisse mat x2');
});

test('product nature: several items fall back to name + size, then names, max 100', () => {
  const item = (n) => ({ id: n, qty: 1, name: { fr: `Tableau numéro ${n}` },
    options: [opt('dimensions', '120 × 80 cm'), opt('encadrement', 'Caisse américaine'), opt('cadre', 'Bois naturel')] });
  const two = productNature({ items: [item(1), item(2)] });
  assert.equal(two, 'Tableau numéro 1 120×80 cm + Tableau numéro 2 120×80 cm');
  const many = productNature({ items: [1, 2, 3, 4, 5].map(item) });
  assert.ok(many.length <= 100 && !many.includes('cm'), many);
});

test('FRAGILE = 0: the 5 DH « fragile » option is not taken', () => {
  const base = { reference: 'CMD-F', total: 500, customer: { name: 'A', phone: '0612345678', city: 'Rabat', address: 'Rue 1' } };
  const consol = { id: 'CON-001', qty: 1, name: { fr: 'Console' }, options: [] };
  assert.equal(parcelFields({ ...base, items: [consol] }).FRAGILE, 0);
});

test('pickup request fields from the settings', () => {
  assert.deepEqual(
    pickupFields({ phone: '+212 6 12 34 56 78', city: 'Casablanca - Maarif', address: 'Atelier, Rue 5' }, { comment: 'Après 14 h' }),
    { PHONE: '0612345678', CITY: 'Casablanca - Maarif', ADDRESS: 'Atelier, Rue 5', COMMENT: 'Après 14 h', STICKERS: true },
  );
  assert.equal(pickupFields({}, { stickers: false }).STICKERS, false);
});

test('phone sent as 0XXXXXXXXX, COD = order total', () => {
  const f = parcelFields({ reference: 'CMD-P', total: 1290.4,
    customer: { name: 'A', phone: '+212 6 12 34 56 78', city: 'Rabat', address: 'Rue 1' }, items: [] });
  assert.equal(f.PHONE, '0612345678');
  assert.equal(f.COD, 1290);
});

test('label: CMD-KGF4TH fits in 6 lines, landmark kept, product shortened', () => {
  const order = {
    customer: { address: 'Quartier bachkou residence portes californie', notes: 'À côté de carrefour Bachkou immeuble Nassim étage 3 appt 8' },
    items: [{ id: 'TAB-002', qty: 1, name: { fr: 'L’Herbier des pierres' },
      options: [opt('dimensions', '120 × 80 cm'), opt('encadrement', 'Caisse américaine'), opt('cadre', 'Bois naturel')] }],
  };
  const { address, nature } = labelText(order);
  assert.ok(address.includes('immeuble Nassim étage 3 appt 8'), address);
  const lines = Math.ceil((2 + address.length) / 30) + Math.ceil((21 + nature.length) / 30);
  assert.ok(lines <= 6, `${lines} lines: ${address} | ${nature}`);
});

test('label: a short address keeps the full product detail', () => {
  const order = {
    customer: { address: 'Imm. 4, étage 2, appt 6, Rue Atlas', notes: '' },
    items: [{ id: 'TAB-002', qty: 1, name: { fr: 'L’Herbier des pierres' },
      options: [opt('dimensions', '120 × 80 cm'), opt('encadrement', 'Caisse américaine'), opt('cadre', 'Bois naturel')] }],
  };
  assert.equal(labelText(order).nature, 'L’Herbier des pierres 120×80 cm, Caisse américaine, Bois naturel');
});

test('faux cadre: no frame colour on the label (orders placed before 2026-12-03)', () => {
  const order = { items: [{ id: 'TAB-002', qty: 1, name: { fr: 'L’Herbier des pierres' },
    options: [opt('dimensions', '120 × 80 cm'), opt('encadrement', 'Faux cadre', { valueId: 'faux-cadre' }), opt('cadre', 'Doré', { valueId: 'dore' })] }] };
  assert.equal(productNature(order), 'L’Herbier des pierres 120×80 cm, Faux cadre');
});

/* ---------- City suggestion for the admin's Forcelog box ---------- */
import { suggestCity } from '../src/lib/forcelog.js';

const CITIES = ['Marrakech', 'Rabat', 'RABAT', 'Temara', 'Mohammedia', 'El Jadida', 'Sale El Jadida', 'Tan Tan',
  'Agadir', 'Bouskoura', 'Azemmour', 'Casablanca - Maarif', 'Casablanca - Sidi Bernoussi', 'Casablanca - Les Hopitaux',
  'Casablanca - Route d Azemmour', 'Casablanca - Derb Omar', 'Autre Quartier - Casablanca',
  'Damane Cash Dar Bouazza Rahma Diar Annawre'].map((name, k) => ({ code: `C${k}`, name }));
const guess = async (city, address = '') => (await suggestCity({ city, address }, CITIES))?.name ?? null;

test('suggest: exact city, first spelling when Forcelog lists it twice', async () => {
  assert.equal(await guess('marrakech'), 'Marrakech');
  assert.equal(await guess('Rabat', 'Agdal'), 'Rabat');
});

test('suggest: typos and spacing', async () => {
  assert.equal(await guess('Mihammedia'), 'Mohammedia');
  assert.equal(await guess('Temera'), 'Temara');
  assert.equal(await guess('Eljadida'), 'El Jadida');
  assert.equal(await guess('Tantan'), 'Tan Tan');
});

test('suggest: Casablanca quartier from a distinctive word of the address', async () => {
  assert.equal(await guess('Casablanca', 'Res naoual bd el qods bernoussi'), 'Casablanca - Sidi Bernoussi');
  assert.equal(await guess('Casa', 'Rue Hopitaux'), 'Casablanca - Les Hopitaux');
  assert.equal(await guess('Casa', 'Maarif'), 'Casablanca - Maarif');
  // « omar » alone is too short to stand for Derb Omar (avenue Omar Ibn Khattab…).
  assert.equal(await guess('Casablanca', 'avenue Omar ibn khattab'), 'Autre Quartier - Casablanca');
});

test('suggest: towns around Casablanca and Dar Bouazza', async () => {
  assert.equal(await guess('CASA', 'Zenith Hills, Victoria Bouskoura'), 'Bouskoura');
  assert.equal(await guess('Casablanca, bouskoura', 'villa 2'), 'Bouskoura');
  assert.equal(await guess('Dar Bouazza', 'Lotissement palm hills'), 'Casablanca - Route d Azemmour');
  assert.equal(await guess('Casablanca', 'Ocean bay Residence Darbouazza'), 'Casablanca - Route d Azemmour');
});

test('suggest: city written in the address or the city box', async () => {
  assert.equal(await guess('Residence les cedres imm3 ouled mtaa temara'), 'Temara');
  assert.equal(await guess('Wl Agadir', 'Tikiouine'), 'Agadir');
  assert.equal(await guess('Maarif'), 'Casablanca - Maarif');
  assert.equal(await guess('Ville inconnue', 'rue 1'), null);
});

/* ---------- Forcelog's limits are bytes, not characters ---------- */

test('product nature: 100 bytes, sizes kept, no « & » (CMD-ZKD9W8, refused twice)', () => {
  const order = { items: [
    { id: 'A', qty: 1, name: { fr: 'Nuages de matière — bordeaux & rose' },
      options: [opt('dimensions', '2 × 80 × 120 cm'), opt('encadrement', 'Cadre caisse américaine'), opt('cadre', 'Marron')] },
    { id: 'B', qty: 1, name: { fr: 'Vagues organiques — olive & rouille' },
      options: [opt('dimensions', '80 × 120 cm'), opt('encadrement', 'Cadre caisse américaine'), opt('cadre', 'Doré')] },
  ] };
  const nature = productNature(order);
  assert.equal(nature, 'Nuages de matière - bordeaux et rose 2x80x120 + Vagues organiques - olive et rouille 80x120');
  assert.ok(Buffer.byteLength(nature) <= 100);
});

test('« & » and quotes: name, address and notes fit even once HTML-escaped', () => {
  const f = parcelFields({
    reference: 'CMD-TEST01', total: 500,
    customer: { name: 'Sara & Ali '.repeat(8), phone: '0612345678', city: 'Rabat', address: "Rue de l'Atlas & d'Ifrane ".repeat(6), notes: "Porte d'entrée & cour" },
    items: [{ id: 'X', qty: 1, name: { fr: "L'arbre & l'oiseau ".repeat(8) }, options: [] }],
  });
  for (const [field, max] of [['RECEIVER', 50], ['ADDRESS', 100], ['PRODUCT_NATURE', 100]]) {
    assert.ok(f[field] && !f[field].includes('&'), field);
    assert.ok(Buffer.byteLength(f[field].replace(/'/g, '&#039;')) <= max, `${field}: ${f[field]}`);
  }
});

test('every text field fits in bytes, accents and Arabic included', () => {
  for (const word of ['é', 'شارع ', '😀', 'résidence ']) {
    const f = parcelFields({
      reference: 'CMD-ZKD9W8', total: 2800,
      customer: { name: word.repeat(50), phone: '0612345678', city: 'Rabat', address: word.repeat(60), notes: word.repeat(30) },
      items: Array(5).fill({ id: 'X', qty: 1, name: { fr: word.repeat(12) }, options: [] }),
    }, { ticket: { number: 1, of: 2, cod: 2500 } });
    for (const [field, max] of [['RECEIVER', 50], ['ADDRESS', 100], ['PRODUCT_NATURE', 100]]) {
      assert.ok(f[field] && Buffer.byteLength(f[field]) <= max, `${field}: ${f[field]}`);
      assert.ok(!f[field].includes('\uFFFD') && f[field].isWellFormed(), field);
    }
  }
});
