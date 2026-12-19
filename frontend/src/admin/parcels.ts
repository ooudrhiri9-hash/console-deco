import type { Order } from '@/admin/types';

/**
 * Les tickets Forcelog d'une commande. Forcelog n'encaisse pas plus de 2500 DH
 * par colis : au-delà, la commande part en plusieurs tickets (2800 = 2500 + 300).
 * Même règle que backend/src/lib/parcels.js, qui fait foi.
 */
export const MAX_COD = 2500;

export type Parcel = NonNullable<NonNullable<Order['forcelog']>['parcels']>[number];

export function splitCod(total: number): number[] {
  let left = Math.max(0, Math.round(total || 0));
  const parts: number[] = [];
  while (left > MAX_COD) {
    parts.push(MAX_COD);
    left -= MAX_COD;
  }
  return [...parts, left];
}

/** Les tickets encore chez Forcelog, un seul ou plusieurs. */
export function parcelsOf(order: Order): Parcel[] {
  const f = order.forcelog;
  if (f?.parcels?.length) return f.parcels.filter((p) => !p.cancelled);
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

export const codesOf = (order: Order) => parcelsOf(order).map((p) => p.trackingNumber).join(' + ');
