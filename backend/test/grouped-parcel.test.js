import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parcelFields } from '../src/lib/forcelog.js';
import { clientKey, createParcels, groupOf, groupOrders, parcelsOf, sameClientOrders, withOrderLock, withOrderLocks } from '../src/lib/parcels.js';

const O = (n, total, x = {}) => ({
  reference: `CMD-AAAAA${n}`, total, status: 'confirmee',
  customer: { name: 'A', phone: '0612345678', city: 'Rabat', address: `Rue ${n}` },
  items: [{ id: `T${n}`, qty: 1, name: { fr: `Tableau ${n}` }, options: [] }], ...x,
});

test('one parcel for three orders: summed amount, every product, first address', async () => {
  const whole = groupOrders([O(1, 300), O(2, 400), O(3, 500)]);
  const f = parcelFields(whole);
  assert.equal(f.COD, 1200);
  assert.equal(f.ORDER_NUM, 'CMD-AAAAA1');
  assert.equal(f.ADDRESS, 'Rue 1');
  assert.equal(f.PRODUCT_NATURE, '3 commandes - Tableau 1 + Tableau 2 + Tableau 3');
  const sent = [];
  const r = await createParcels(whole, {}, { addParcel: async (o) => { sent.push(o); return { trackingNumber: 'F1', cityName: '' }; } });
  assert.equal(sent.length, 1);
  assert.deepEqual(r.parcels, [{ trackingNumber: 'F1', cod: 1200 }]);
});

test('long names: the label never passes 100 bytes and still says how many orders', () => {
  const long = (n) => O(n, 1500, { items: Array(3).fill({ id: 'X', qty: 1, name: { fr: 'Élégance « dorée » & caractère' }, options: [] }) });
  for (const ticket of [undefined, { number: 1, of: 2, cod: 2500 }]) {
    const f = parcelFields(groupOrders([long(1), long(2)]), { ticket });
    assert.ok(Buffer.byteLength(f.PRODUCT_NATURE) <= 100);
    assert.match(f.PRODUCT_NATURE, /^2 commandes - /);
  }
});

test('a single order is unchanged', () => {
  const o = O(1, 300);
  assert.equal(groupOrders([o]), o);
  assert.deepEqual(groupOf(o), [o.reference]);
  assert.equal(parcelsOf({ ...o, forcelog: { trackingNumber: 'F1', cod: 900, group: ['a', 'b'] } })[0].cod, 900);
});

test('same client: by phone however typed; only what can still be grouped', () => {
  assert.equal(clientKey(O(1, 1, { customer: { phone: '+212 6 12-34-56-78' } })), clientKey(O(2, 1)));
  const orders = [
    O(1, 300), O(2, 400, { customer: { ...O(2, 1).customer, phone: '+212612345678' }, status: 'nouvelle' }),
    O(3, 500, { status: 'expediee', forcelog: { trackingNumber: 'F3', parcelStatus: 'NEW_PARCEL' } }),
    O(4, 500, { status: 'expediee', forcelog: { trackingNumber: 'F4', parcelStatus: 'PICKED_UP' } }),
    O(5, 500, { status: 'livree' }), O(6, 500, { status: 'annulee' }),
    O(7, 500, { customer: { ...O(7, 1).customer, phone: '0699999999' } }),
    O(8, 500, { customer: { phone: '' } }), O(9, 500, { customer: { phone: '' } }),
  ];
  const m = sameClientOrders(orders);
  assert.deepEqual([...m.keys()], ['CMD-AAAAA1', 'CMD-AAAAA2']);
  assert.deepEqual(m.get('CMD-AAAAA1').map((o) => o.reference), ['CMD-AAAAA2', 'CMD-AAAAA3']);
  assert.equal(m.get('CMD-AAAAA1')[1].trackingNumber, 'F3');
});

test('several locks: no overlap, no deadlock, whatever the order', async () => {
  let inside = 0; let most = 0;
  const work = async () => { inside += 1; most = Math.max(most, inside); await new Promise((r) => setTimeout(r, 5)); inside -= 1; return 'ok'; };
  const r = await Promise.all([withOrderLocks(['a', 'b'], work), withOrderLocks(['b', 'a', 'b'], work), withOrderLock('a', work)]);
  assert.deepEqual(r, ['ok', 'ok', 'ok']);
  assert.equal(most, 1);
});
