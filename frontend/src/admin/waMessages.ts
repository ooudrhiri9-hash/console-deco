/**
 * Le message WhatsApp de confirmation, envoyé à la main depuis /admin.
 *
 * Le bouton ouvre WhatsApp (téléphone ou WhatsApp Web) sur la conversation du
 * client avec le texte déjà écrit ; il ne reste qu'à appuyer sur Envoyer.
 * Gratuit, depuis le numéro habituel de la boutique, sans compte API.
 *
 * Un message simple, sans émojis : en français, en anglais pour les
 * commandes passées sur /en.
 */
import type { Order } from './types';
import { site } from '@/config/site';
import { routes } from '@/lib/routes';

/**
 * Le lien personnel « Modifier ma commande » ('' sans clé). Adresse publique
 * du site, pas celle de l'admin : le client l'ouvre sur maisondeco.ma.
 */
export function editUrl(o: Order): string {
  if (!o.editKey) return '';
  return `${site.url}${routes.orderEdit(o.locale === 'en' ? 'en' : 'fr')}?ref=${o.reference}&cle=${o.editKey}`;
}

/** Le lien ne sert que tant que la commande peut encore changer (même règle que l'API). */
export const linkActive = (o: Order): boolean =>
  o.channel !== 'whatsapp' && !o.forcelog?.trackingNumber && ['nouvelle', 'confirmee'].includes(o.status);

/** Numéro marocain -> chiffres attendus par wa.me : 06 12… -> 212612… ; '' si inutilisable. */
export function waNumber(raw: string): string {
  let d = String(raw || '').replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  if (d.length === 10 && d.startsWith('0')) d = `212${d.slice(1)}`;
  if (d.length === 9 && /^[5-7]/.test(d)) d = `212${d}`;
  return d.length >= 11 && d.length <= 15 ? d : '';
}

const amount = (n: number) => new Intl.NumberFormat('fr-FR').format(n).replace(/[  ]/g, ' ');
const firstName = (o: Order) => String(o.customer.name || '').trim().split(/\s+/)[0] || '';

function items(o: Order, en: boolean) {
  return o.items
    .map((i) => {
      const name = (en ? i.name.en : i.name.fr) || i.name.fr || i.id;
      const opts = (i.options || []).map((x) => (en ? x.label.en : x.label.fr) || x.label.fr).filter(Boolean);
      return `- ${name}${opts.length ? ` (${opts.join(', ')})` : ''} × ${i.qty}`;
    })
    .join('\n');
}

export function confirmMessage(o: Order): string {
  const name = firstName(o);
  const where = [o.customer.city, o.customer.address].filter(Boolean).join(' — ');
  const link = linkActive(o) ? editUrl(o) : '';
  if (o.locale === 'en') {
    return [
      `Hello ${name},`,
      `Thank you for your order ${o.reference} at Maison Déco.`,
      '',
      items(o, true),
      o.quoteOnly || !o.total
        ? 'Price: we will confirm it with you here.'
        : `Total: ${amount(o.total)} DH, cash on delivery.`,
      `Delivery: ${where}`,
      '',
      'Could you confirm your order?',
      ...(link ? ['', 'A mistake (product, size, frame, address)? You can correct it here:', link] : []),
    ].join('\n');
  }
  return [
    `Bonjour ${name},`,
    `Merci pour votre commande ${o.reference} chez Maison Déco.`,
    '',
    items(o, false),
    o.quoteOnly || !o.total
      ? 'Prix : nous vous le confirmons ici.'
      : `Total : ${amount(o.total)} DH, à payer à la livraison.`,
    `Livraison : ${where}`,
    '',
    'Pouvez-vous nous confirmer votre commande ?',
    ...(link ? ['', 'Une erreur (produit, format, cadre, adresse) ? Vous pouvez la corriger ici :', link] : []),
  ].join('\n');
}

/**
 * Lien qui ouvre la conversation avec le message prêt ; '' si le numéro est
 * inutilisable. Pas wa.me : sa redirection vers api.whatsapp.com abîme les
 * émojis (👋 devient « � »). L'adresse finale, appelée directement, les garde.
 */
export function confirmLink(o: Order): string {
  const to = waNumber(o.customer.phone);
  return to
    ? `https://api.whatsapp.com/send/?phone=${to}&text=${encodeURIComponent(confirmMessage(o))}&type=phone_number&app_absent=0`
    : '';
}
