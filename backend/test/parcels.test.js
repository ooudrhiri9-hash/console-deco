import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parcelFields } from '../src/lib/forcelog.js';
import { createParcels, parcelsOf, splitCod, withOrderLock, withStatus } from '../src/lib/parcels.js';

const ORDER = {
  reference: 'CMD-VQJJA5', total: 2800,
  customer: { name: 'A', phone: '0612345678', city: 'Rabat', address: 'Rue 1' },
  items: [{ id: 'TAB-1', qty: 1, name: { fr: 'Duo' }, options: [] }],
};
const twoTickets = () => ({ ...ORDER, forcelog: { trackingNumber: 'F1', parcels: [{ trackingNumber: 'F1', cod: 2500 }, { trackingNumber: 'F2', cod: 300 }] } });
const at = '2026-12-14T10:00:00Z';

test('split: 2500 DH at most per ticket, the sum is the total', () => {
  assert.deepEqual(splitCod(2800), [2500, 300]);
  assert.deepEqual(splitCod(2500), [2500]);
  assert.deepEqual(splitCod(780), [780]);
  assert.deepEqual(splitCod(5300), [2500, 2500, 300]);
  assert.deepEqual(splitCod(5000), [2500, 2500]);
});

test('ticket fields: own amount and number, full price on the label; a single parcel is unchanged', () => {
  const f = parcelFields(ORDER, { ticket: { number: 2, of: 2, cod: 300 } });
  assert.equal(f.COD, 300);
  assert.equal(f.ORDER_NUM, 'CMD-VQJJA5-2');
  assert.equal(f.PRODUCT_NATURE, 'Ticket 2/2 (total 2800 DH) - Duo');
  const one = parcelFields({ ...ORDER, total: 780 });
  assert.equal(one.COD, 780);
  assert.equal(one.ORDER_NUM, 'CMD-VQJJA5');
  assert.equal(one.PRODUCT_NATURE, 'Duo');
  const long = parcelFields({ ...ORDER, items: Array(6).fill({ id: 'X', qty: 1, name: { fr: 'Tableau au nom assez long' } }) }, { ticket: { number: 1, of: 2, cod: 2500 } });
  assert.ok(long.PRODUCT_NATURE.length <= 100);
});

test('create: both tickets with the right amounts', async () => {
  const sent = [];
  const r = await createParcels(ORDER, { city: 'Rabat' }, {
    addParcel: async (_o, opt) => { sent.push(opt); return { trackingNumber: `F${sent.length}`, cityName: 'Rabat' }; },
  });
  assert.deepEqual(r, { parcels: [{ trackingNumber: 'F1', cod: 2500 }, { trackingNumber: 'F2', cod: 300 }], cityName: 'Rabat' });
  assert.deepEqual(sent[1], { city: 'Rabat', ticket: { number: 2, of: 2, cod: 300 } });
});

test('create: second refused → first deleted; not deletable → reported', async () => {
  const deleted = [];
  const add = async (_o, { ticket }) => { if (ticket.number === 2) throw new Error('refus'); return { trackingNumber: 'F1' }; };
  await assert.rejects(createParcels(ORDER, {}, { addParcel: add, deleteParcel: async (c) => deleted.push(c) }),
    (e) => e.left.length === 0 && /Ticket 2\/2 refusé/.test(e.message));
  assert.deepEqual(deleted, ['F1']);
  await assert.rejects(createParcels(ORDER, {}, { addParcel: add, deleteParcel: async () => { throw new Error('non'); } }),
    (e) => e.left[0].trackingNumber === 'F1' && /F1/.test(e.message));
});

test('status: delivered only when both tickets are', () => {
  let o = twoTickets();
  let r = withStatus(o, 'F2', { status: 'DELIVERED', secondary: '', at });
  assert.equal(r.delivered, false);
  assert.equal(r.forcelog.problem, false);
  o = { ...o, forcelog: r.forcelog };
  r = withStatus(o, 'F1', { status: 'REFUSED', secondary: '', at });
  assert.equal(r.delivered, false);
  assert.equal(r.forcelog.problem, true);
  assert.equal(r.forcelog.parcelStatus, 'REFUSED');
  o = { ...o, forcelog: r.forcelog };
  r = withStatus(o, 'F1', { status: 'DELIVERED', secondary: '', at });
  assert.equal(r.delivered, true);
  assert.equal(r.forcelog.problem, false);
});

test('status: an order with one parcel works as before', () => {
  const o = { ...ORDER, forcelog: { trackingNumber: 'F1' } };
  assert.equal(parcelsOf(o).length, 1);
  const r = withStatus(o, 'F1', { status: 'DELIVERED', secondary: '', at });
  assert.equal(r.delivered, true);
  assert.equal('parcels' in r.forcelog, false);
});

test('lock: same order one after the other, also after an error', async () => {
  const log = [];
  const slow = withOrderLock('A', async () => { await new Promise((r) => setTimeout(r, 20)); log.push(1); throw new Error('x'); });
  const next = withOrderLock('A', async () => log.push(2));
  await assert.rejects(slow);
  await next;
  assert.deepEqual(log, [1, 2]);
});

test('three tickets: 6000 DH; third refused → the first two are deleted', async () => {
  assert.deepEqual(splitCod(6000), [2500, 2500, 1000]);
  const deleted = [];
  let n = 0;
  const add = async (_o, { ticket }) => { if (ticket.number === 3) throw new Error('refus'); n += 1; return { trackingNumber: `F${n}` }; };
  await assert.rejects(createParcels({ ...ORDER, total: 6000 }, {}, { addParcel: add, deleteParcel: async (c) => deleted.push(c) }), /Ticket 3\/3 refusé/);
  assert.deepEqual(deleted, ['F1', 'F2']);
});
