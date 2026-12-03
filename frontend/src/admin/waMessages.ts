/**
 * Le message WhatsApp de confirmation, envoyé à la main depuis /admin.
 *
 * Le bouton ouvre WhatsApp (téléphone ou WhatsApp Web) sur la conversation du
 * client avec le texte déjà écrit ; il ne reste qu'à appuyer sur Envoyer.
 * Gratuit, depuis le numéro habituel de la boutique, sans compte API.
 *
 * Français et darija dans le même message ; anglais pour les commandes
 * passées sur /en.
 */
import type { Order } from './types';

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
      return `• ${name}${opts.length ? ` (${opts.join(', ')})` : ''} × ${i.qty}`;
    })
    .join('\n');
}

export function confirmMessage(o: Order): string {
  const name = firstName(o);
  const where = [o.customer.city, o.customer.address].filter(Boolean).join(' — ');
  if (o.locale === 'en') {
    return [
      `Hello ${name} 👋`,
      `Thank you for your order ${o.reference} at Maison Déco.`,
      '',
      items(o, true),
      o.quoteOnly || !o.total
        ? '💵 Price: we will confirm it with you here'
        : `💵 Total: ${amount(o.total)} DH, cash on delivery`,
      `📍 ${where}`,
      '',
      'Could you confirm your order? Reply *YES* to confirm, or tell us what to change.',
    ].join('\n');
  }
  return [
    `Bonjour ${name} 👋`,
    `Merci pour votre commande ${o.reference} chez Maison Déco.`,
    '',
    items(o, false),
    o.quoteOnly || !o.total
      ? '💵 Prix : nous vous le confirmons ici'
      : `💵 Total : ${amount(o.total)} DH, à payer à la livraison`,
    `📍 ${where}`,
    '',
    'Pouvez-vous confirmer votre commande ? Répondez *OUI* pour confirmer, ou dites-nous ce qu’il faut changer.',
    '',
    `السلام ${name} 👋`,
    'شكرا على الطلبية ديالك عند Maison Déco.',
    'عافاك جاوبنا بـ *نعم* باش نأكدو الطلبية ونصيفطوها ليك، ولا قول لينا شنو بغيتي تبدل.',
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
