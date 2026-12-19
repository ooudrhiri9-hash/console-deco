/**
 * The Forcelog parcels (« tickets ») of an order.
 *
 * Forcelog refuses to collect more than 2500 DH on one parcel. A dearer order
 * goes out as several tickets to the same customer: 2800 DH = 2500 + 300.
 *
 * `order.forcelog.trackingNumber` is always the first ticket, so « a parcel
 * exists » is tested the same way for every order. Only an order with several
 * tickets carries `order.forcelog.parcels`, one entry each:
 * { trackingNumber, cod, parcelStatus, secondaryStatus, statusAt, problem, cancelled }.
 *
 * Orders of the same customer can share one parcel, so the delivery fee is paid
 * once: each of them then carries the same `order.forcelog`, with `group` (the
 * references) and `cod` (the amount collected for all of them).
 */
import { addParcel, deleteParcel, isDeliveredStatus, isProblemStatus } from './forcelog.js';
import { moroccanPhone } from './order.js';

/** The most Forcelog collects on one parcel (DH). */
export const MAX_COD = 2500;

/** 2800 → [2500, 300]; 2500 → [2500]. */
export function splitCod(total) {
  let left = Math.max(0, Math.round(Number(total) || 0));
  const parts = [];
  while (left > MAX_COD) {
    parts.push(MAX_COD);
    left -= MAX_COD;
  }
  return [...parts, left];
}

/** Every ticket of the order, one or several; [] when none was created. */
export function parcelsOf(order) {
  const f = order?.forcelog;
  if (f?.parcels?.length) return f.parcels;
  if (!f?.trackingNumber) return [];
  return [{
    trackingNumber: f.trackingNumber,
    cod: f.cod ?? order.total,
    parcelStatus: f.parcelStatus,
    secondaryStatus: f.secondaryStatus,
    statusAt: f.statusAt,
    problem: f.problem,
  }];
}

/** Tickets that still exist at Forcelog. */
export const livingParcels = (order) => parcelsOf(order).filter((p) => !p.cancelled);

export const hasParcel = (order, code) => parcelsOf(order).some((p) => p.trackingNumber === code);

/**
 * The order's `forcelog` after a status change on one ticket, and whether
 * everything is delivered. With several tickets the order's own status is the
 * one that needs attention: a problem first, else the first ticket not
 * delivered yet.
 */
export function withStatus(order, code, { status, secondary, at }) {
  const f = order.forcelog;
  const change = (p) => ({
    ...p,
    parcelStatus: status || p.parcelStatus || '',
    secondaryStatus: secondary,
    statusAt: at,
    problem: isProblemStatus(status),
  });
  if (!f.parcels?.length) return { forcelog: change(f), delivered: isDeliveredStatus(status) };

  const parcels = f.parcels.map((p) => (p.trackingNumber === code ? change(p) : p));
  const done = (p) => !p.cancelled && isDeliveredStatus(p.parcelStatus);
  const shown = parcels.find((p) => p.problem) || parcels.find((p) => !done(p)) || parcels[parcels.length - 1];
  return {
    forcelog: {
      ...f,
      parcels,
      parcelStatus: shown.parcelStatus || '',
      secondaryStatus: shown.secondaryStatus || '',
      statusAt: at,
      problem: Boolean(f.incomplete) || parcels.some((p) => p.problem || p.cancelled),
    },
    delivered: !f.incomplete && parcels.every(done),
  };
}

/**
 * Creates every ticket of the order, or none: when one is refused, those
 * already created are deleted, so the customer is never asked for part of the
 * price. Returns { parcels, cityName }. Throws Forcelog's message; `left` on
 * the error lists the tickets that could not be deleted.
 */
export async function createParcels(order, { city } = {}, api = { addParcel, deleteParcel }) {
  const amounts = splitCod(order.total);
  const parcels = [];
  let cityName = '';
  for (const [k, cod] of amounts.entries()) {
    try {
      const ticket = amounts.length > 1 ? { number: k + 1, of: amounts.length, cod } : undefined;
      const made = await api.addParcel(order, { city, ticket });
      parcels.push({ trackingNumber: made.trackingNumber, cod });
      cityName ||= made.cityName;
    } catch (e) {
      // No answer is not a refusal: the parcel may exist at Forcelog.
      if (['TimeoutError', 'AbortError', 'TypeError'].includes(e.name)) {
        e = new Error('Forcelog n’a pas répondu : vérifiez dans Forcelog qu’aucun colis n’a été créé pour ce client avant de renvoyer');
      }
      if (!parcels.length) throw e;
      const left = [];
      for (const p of parcels) {
        try { await api.deleteParcel(p.trackingNumber); } catch { left.push(p); }
      }
      const error = new Error(left.length
        ? `Ticket ${k + 1}/${amounts.length} refusé — ${e.message}. Le ticket ${left.map((p) => p.trackingNumber).join(', ')} est resté chez Forcelog : annulez-le avant de renvoyer.`
        : `Ticket ${k + 1}/${amounts.length} refusé — ${e.message}. Les tickets déjà créés ont été supprimés.`);
      error.left = left;
      error.cityName = cityName;
      throw error;
    }
  }
  return { parcels, cityName };
}

/** The customer behind an order: the phone number, however it was typed. */
export const clientKey = (order) => {
  const phone = order?.customer?.phone;
  const digits = String(phone ?? '').replace(/\D/g, '');
  return moroccanPhone(phone) || (digits.length >= 9 ? digits : '');
};

/** Forcelog statuses before the courier has the parcel: it can still be deleted. */
export const NOT_PICKED_UP = ['NEW_PARCEL', 'WAITING_PICKUP'];

/**
 * reference → the customer's other orders that could share its parcel: not
 * sent yet, or sent in a parcel that can still be cancelled. Only for orders
 * still to be sent.
 */
export function sameClientOrders(orders) {
  const toSend = (o) => ['nouvelle', 'confirmee'].includes(o.status) && !o.forcelog?.trackingNumber;
  const waiting = (o) => o.status === 'expediee' && o.forcelog?.trackingNumber
    && ['', ...NOT_PICKED_UP].includes(o.forcelog.parcelStatus || '');
  const byClient = new Map();
  for (const o of orders) {
    const key = clientKey(o);
    if (key && (toSend(o) || waiting(o))) byClient.set(key, [...(byClient.get(key) || []), o]);
  }
  const out = new Map();
  for (const group of byClient.values()) {
    for (const o of group.length > 1 ? group.filter(toSend) : []) {
      out.set(o.reference, group.filter((x) => x !== o).map((x) => ({
        reference: x.reference,
        status: x.status,
        createdAt: x.createdAt,
        total: x.total,
        quoteOnly: Boolean(x.quoteOnly),
        city: x.customer.city,
        address: x.customer.address,
        ...(x.forcelog?.trackingNumber ? { trackingNumber: x.forcelog.trackingNumber } : {}),
      })));
    }
  }
  return out;
}

/** Orders of one customer as a single one, for the parcel: the first gives the address. */
export function groupOrders(orders) {
  if (orders.length < 2) return orders[0];
  return {
    ...orders[0],
    grouped: orders.length,
    items: orders.flatMap((o) => o.items || []),
    total: orders.reduce((n, o) => n + o.total, 0),
  };
}

/** The references sharing this order's parcel, itself included. */
export const groupOf = (order) => order?.forcelog?.group || [order?.reference];

/**
 * One change at a time per order. Forcelog reports the two tickets of an order
 * in the same second: without this the second write would erase the first.
 * (One API process: an in-memory queue is enough.)
 */
const queues = new Map();
export async function withOrderLock(reference, work) {
  const before = queues.get(reference) || Promise.resolve();
  const run = before.then(work);
  const tail = run.catch(() => {});
  queues.set(reference, tail);
  try {
    return await run;
  } finally {
    if (queues.get(reference) === tail) queues.delete(reference);
  }
}

/** The same for several orders. Always locked in the same order: no deadlock. */
export const withOrderLocks = (references, work) => [...new Set(references)].sort()
  .reduceRight((next, ref) => () => withOrderLock(ref, next), work)();
