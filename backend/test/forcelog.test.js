import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deliveryAddress, labelText, parcelFields, productNature } from '../src/lib/forcelog.js';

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

test('FRAGILE = 1 always: furniture and canvases', () => {
  const base = { reference: 'CMD-F', total: 500, customer: { name: 'A', phone: '0612345678', city: 'Rabat', address: 'Rue 1' } };
  const consol = { id: 'CON-001', qty: 1, name: { fr: 'Console' }, options: [] };
  assert.equal(parcelFields({ ...base, items: [consol] }).FRAGILE, 1);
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
