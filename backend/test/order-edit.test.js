import assert from 'node:assert/strict';
import test from 'node:test';

process.env.AUTH_SECRET = 'test-secret-long-enough';
const { buildOrder } = await import('../src/lib/order.js');
const { clientEditBlocked, editKey, editPatch, publicOrder, validEditKey } = await import('../src/lib/orderEdit.js');

const L = (fr) => ({ fr, en: fr });
const tableau = (price = 400) => ({
  id: 'TAB-1', slug: 'tab-1', name: L('Tableau'), price,
  options: [
    { id: 'format', kind: 'size', name: L('Format'), values: [{ id: 's', label: L('50 × 75') }, { id: 'l', label: L('80 × 120'), extra: 300 }] },
    { id: 'encadrement', kind: 'frame', name: L('Encadrement'), values: [{ id: 'faux-cadre', label: L('Faux cadre') }, { id: 'caisse-americaine', label: L('Caisse'), extra: 100 }] },
    { id: 'cadre', kind: 'frame', name: L('Couleur'), values: [{ id: 'noir', label: L('Noir') }, { id: 'beige', label: L('Beige') }] },
  ],
});
const table = { id: 'CON-1', slug: 'con-1', name: L('Console'), price: 2000 };
const settings = { shippingFlatRate: 50, freeShippingThreshold: 1000 };
const who = { name: 'Test Client', phone: '0612345678', city: 'Rabat', address: '1 rue X' };
const order = (items, catalogue = [tableau(), table]) =>
  ({ ...buildOrder({ customer: who, items }, catalogue, settings).order, status: 'confirmee' });
const small = { id: 'TAB-1', qty: 1, options: { format: 's', encadrement: 'faux-cadre' } };

test('the key opens its own order only', () => {
  const key = editKey('CMD-AAAAAA');
  assert.equal(key.length, 24);
  assert.ok(validEditKey('CMD-AAAAAA', key));
  for (const bad of [undefined, '', 'x', ['a'], 'é'.repeat(24), editKey('CMD-BBBBBB')]) assert.equal(validEditKey('CMD-AAAAAA', bad), false);
});

test('blocked once shipped, cancelled, or with a Forcelog parcel', () => {
  const o = order([small]);
  assert.equal(clientEditBlocked(o), null);
  assert.equal(clientEditBlocked({ ...o, status: 'nouvelle' }), null);
  assert.equal(clientEditBlocked({ ...o, forcelog: { trackingNumber: 'F-1' } }), 'shipped');
  assert.equal(clientEditBlocked({ ...o, status: 'livree' }), 'shipped');
  assert.equal(clientEditBlocked({ ...o, status: 'annulee' }), 'cancelled');
  assert.equal(clientEditBlocked({ ...o, channel: 'whatsapp' }), 'shipped');
});

test('an address change keeps the agreed price and delivery', () => {
  const o = order([small]);
  const { patch } = editPatch(o, { customer: { ...who, address: '2 rue Y' }, items: [small] }, [tableau(999)], { shippingFlatRate: 80 });
  assert.equal(patch.customer.address, '2 rue Y');
  assert.deepEqual([patch.subtotal, patch.shipping, patch.total], [400, 50, 450]);
  assert.equal(patch.status, 'nouvelle');
  assert.equal(patch.edits[0].customer.address, '1 rue X');
  assert.equal(patch.edits[0].status, 'confirmee');
});

test('a new size and frame take the catalogue price, never the browser one', () => {
  const o = order([small]);
  const big = { id: 'TAB-1', qty: 2, price: 1, options: { format: 'l', encadrement: 'caisse-americaine', cadre: 'beige' } };
  const { patch } = editPatch(o, { customer: who, items: [big] }, [tableau()], settings);
  assert.deepEqual([patch.items[0].price, patch.subtotal, patch.shipping, patch.total], [800, 1600, 0, 1600]);
});

test('an old faux cadre with a colour still counts as the same line', () => {
  const o = order([small]);
  o.items[0].options.push({ id: 'cadre', valueId: 'noir', name: L('Couleur'), label: L('Noir') });
  const { patch } = editPatch(o, { customer: who, items: [small] }, [tableau(999)], settings);
  assert.equal(patch.items[0].price, 400);
  assert.equal(publicOrder(o).items[0].choice.cadre, undefined);
});

test('custom furniture keeps its depth and becomes a quote', () => {
  const o = order([{ id: 'CON-1', qty: 1 }]);
  const { patch } = editPatch(o, { customer: who, items: [{ id: 'CON-1', qty: 1, options: { 'sur-mesure': '120x40x80' } }] }, [table], settings);
  assert.equal(patch.quoteOnly, true);
  assert.deepEqual(patch.items[0].options[0].custom, { width: 120, depth: 40, height: 80 });
});

test('bad input is refused', () => {
  const o = order([small]);
  assert.ok(editPatch(o, { customer: who, items: [] }, [tableau()], settings).error);
  assert.ok(editPatch(o, { customer: { ...who, phone: '000' }, items: [small] }, [tableau()], settings).error);
  assert.match(editPatch(o, { customer: who, items: [{ id: 'GONE' }, small] }, [tableau()], settings).error, /GONE/);
  assert.ok(editPatch(o, undefined, [tableau()], settings).error);
});

test('the customer page receives nothing internal', () => {
  const seen = JSON.stringify(publicOrder({ ...order([small]), adminNote: 'SECRET', tracking: { fbp: 'SECRET' }, capi: 'SECRET' }));
  assert.ok(!seen.includes('SECRET'));
});
