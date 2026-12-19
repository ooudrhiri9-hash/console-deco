/**
 * Modifier une commande après coup, par le client (lien personnel). Même
 * calcul que la commande : le serveur relit au catalogue le prix de ce qui a
 * changé et garde le prix accepté pour le reste. L'ancienne version est gardée
 * dans `edits`.
 */
import crypto from 'node:crypto';

import { env } from '../env.js';
import { customer, priceItems, totalsFor } from './order.js';

/**
 * La clé du lien client : HMAC de la référence avec AUTH_SECRET. Rien à
 * stocker, impossible à deviner, et la même à chaque fois pour une commande.
 */
export function editKey(reference) {
  const secret = env('AUTH_SECRET');
  if (!secret) return '';
  return crypto.createHmac('sha256', secret).update(`order-edit:${reference}`).digest('base64url').slice(0, 24);
}

export function validEditKey(reference, key) {
  const want = Buffer.from(editKey(reference));
  const got = Buffer.from(typeof key === 'string' ? key : '');
  return want.length > 0 && got.length === want.length && crypto.timingSafeEqual(got, want);
}

/**
 * Pourquoi le CLIENT ne peut plus modifier cette commande (null = il peut).
 * Dès qu'un colis Forcelog existe, l'étiquette est imprimée : seul l'atelier
 * peut annuler le colis. Une vente saisie depuis WhatsApp est un texte libre :
 * rien à choisir ni à rechiffrer.
 */
export function clientEditBlocked(order) {
  if (order.status === 'annulee') return 'cancelled';
  if (order.channel === 'whatsapp' || order.forcelog?.trackingNumber) return 'shipped';
  return ['nouvelle', 'confirmee'].includes(order.status) ? null : 'shipped';
}

/** Les choix qui comptent : un faux cadre n'a pas de couleur (anciennes commandes). */
function realOptions(item) {
  const options = item.options || [];
  const bare = options.some((o) => o.id === 'encadrement' && o.valueId === 'faux-cadre');
  return bare ? options.filter((o) => o.id !== 'cadre') : options;
}

/** Même produit, mêmes choix : le prix accepté vaut encore. */
const lineSignature = (item) =>
  [item.id, ...realOptions(item).map((o) => `${o.id}:${o.valueId}`).sort()].join('|');

/**
 * Le prix accepté à la commande vaut tant que la ligne ne change pas : un prix
 * du catalogue modifié depuis ne doit pas faire bouger le total quand on
 * corrige une adresse ou une quantité. Une ligne dont le produit, le format ou
 * le cadre a changé prend le prix du jour.
 */
export function keepAgreedPrices(priced, order) {
  const agreed = (order?.items || []).filter((i) => i.price > 0);
  const items = priced.items.map((item) => {
    const at = agreed.findIndex((a) => lineSignature(a) === lineSignature(item));
    if (at < 0) return item;
    const [old] = agreed.splice(at, 1);
    return { ...item, price: old.price, lineTotal: old.price * item.qty };
  });
  return { ...priced, items, quoteOnly: items.some((i) => !(i.price > 0)) };
}

const contents = (items) => items.map((i) => `${lineSignature(i)}#${i.qty}`).sort().join('\n');

/** Les totaux après modification : articles inchangés, livraison inchangée. */
export function editTotals(items, order, settings) {
  const totals = totalsFor(items, settings);
  if (typeof order?.shipping !== 'number' || contents(items) !== contents(order.items)) return totals;
  return { ...totals, shipping: order.shipping, total: totals.subtotal + order.shipping };
}

/**
 * Recalcule une commande à partir de { customer, items } envoyés par le client.
 * Elle repasse « nouvelle » : l'atelier reconfirme avant l'expédition.
 * @returns {{ error: string } | { patch: object }}
 */
export function editPatch(order, body, catalogue, settings) {
  const who = customer(body?.customer);
  if (who.error) return { error: who.error };

  const fresh = priceItems(body?.items, catalogue);
  if (fresh.error) return { error: fresh.error };
  if (fresh.rejected.length) {
    return { error: `Article(s) retiré(s) du catalogue : ${fresh.rejected.join(', ')}. Changez de produit, ou écrivez-nous sur WhatsApp.` };
  }
  const { items, quoteOnly } = keepAgreedPrices(fresh, order);
  const { subtotal, shipping, total } = editTotals(items, order, settings);

  const now = new Date().toISOString();
  const before = {
    at: now,
    by: 'client',
    status: order.status,
    customer: order.customer,
    items: order.items,
    subtotal: order.subtotal,
    shipping: order.shipping,
    total: order.total,
  };
  return {
    patch: {
      customer: who.customer,
      items,
      subtotal,
      shipping,
      total,
      quoteOnly,
      status: 'nouvelle',
      // Une confirmation WhatsApp portait sur l'ancienne version.
      confirmation: null,
      clientEditedAt: now,
      edits: [...(order.edits || []), before].slice(-20),
      updatedAt: now,
    },
  };
}

/**
 * Ce que la page « Modifier ma commande » reçoit : de quoi remplir le
 * formulaire, rien d'interne (notes admin, Meta, WhatsApp, Forcelog).
 */
export function publicOrder(order) {
  return {
    reference: order.reference,
    status: order.status,
    blocked: clientEditBlocked(order),
    customer: order.customer,
    items: order.items.map((i) => ({
      id: i.id,
      name: i.name,
      qty: i.qty,
      price: i.price,
      lineTotal: i.lineTotal,
      choice: Object.fromEntries(realOptions(i).map((o) => [o.id, o.valueId])),
      chosen: realOptions(i).filter((o) => o.label?.fr).map((o) => ({ name: o.name, label: o.label })),
    })),
    subtotal: order.subtotal,
    shipping: order.shipping ?? 0,
    total: order.total,
    quoteOnly: Boolean(order.quoteOnly),
  };
}
