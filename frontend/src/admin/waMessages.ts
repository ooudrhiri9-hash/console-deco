/**
 * WhatsApp messages sent by hand from /admin.
 *
 * A button opens WhatsApp (phone or WhatsApp Web) on the customer's chat with
 * the text already written; the person at the admin only presses Send. Free,
 * and from the shop's usual number — no WhatsApp API account needed.
 *
 * French and darija in one message, like the best-performing ads; English for
 * orders placed on /en.
 */
import type { ContactKind, Order } from './types';

/** Moroccan numbers to the digits wa.me expects: 06 12… → 212612…; '' if unusable. */
export function waNumber(raw: string): string {
  let d = String(raw || '').replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  if (d.length === 10 && d.startsWith('0')) d = `212${d.slice(1)}`;
  if (d.length === 9 && /^[5-7]/.test(d)) d = `212${d}`;
  return d.length >= 11 && d.length <= 15 ? d : '';
}

const amount = (n: number) => new Intl.NumberFormat('fr-FR').format(n).replace(/[  ]/g, ' ');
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

function confirm(o: Order): string {
  const name = firstName(o);
  if (o.locale === 'en') {
    return [
      `Hello ${name} 👋`,
      `Thank you for your order ${o.reference} at Maison Déco.`,
      '',
      items(o, true),
      o.quoteOnly || !o.total
        ? '💵 Price: we will confirm it with you here'
        : `💵 Total: ${amount(o.total)} DH, cash on delivery`,
      `📍 ${[o.customer.city, o.customer.address].filter(Boolean).join(' — ')}`,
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
    `📍 ${[o.customer.city, o.customer.address].filter(Boolean).join(' — ')}`,
    '',
    'Pouvez-vous confirmer votre commande ? Répondez *OUI* pour confirmer, ou dites-nous ce qu’il faut changer.',
    '',
    `السلام ${name} 👋`,
    'شكرا على الطلبية ديالك عند Maison Déco.',
    'عافاك جاوبنا بـ *نعم* باش نأكدو الطلبية ونصيفطوها ليك، ولا قول لينا شنو بغيتي تبدل.',
  ].join('\n');
}

function reminder(o: Order): string {
  const name = firstName(o);
  const total = o.quoteOnly || !o.total ? '' : ` (${amount(o.total)} DH)`;
  if (o.locale === 'en') {
    return `Hello ${name}, a quick reminder about your order ${o.reference}${total}. Could you confirm it? Reply *YES* and we will prepare it 🙏`;
  }
  return [
    `Bonjour ${name}, petit rappel pour votre commande ${o.reference}${total}. Pouvez-vous la confirmer ? Répondez *OUI* et nous la préparons 🙏`,
    '',
    `السلام ${name}، غير كنذكروك بالطلبية ديالك ${o.reference}. عافاك جاوبنا بـ *نعم* باش نوجدوها ليك 🙏`,
  ].join('\n');
}

/** Sent when the parcel leaves: the exact cash amount cuts refusals at the door. */
function shipping(o: Order): string {
  const name = firstName(o);
  const cash = o.total ? amount(o.total) : '';
  if (o.locale === 'en') {
    return `Hello ${name} 🚚 Your order ${o.reference} is on its way!${cash ? ` Please have ${cash} DH in cash ready for the courier.` : ''} The courier will call you before arriving.`;
  }
  return [
    `Bonjour ${name} 🚚 Votre commande ${o.reference} est en route !${cash ? ` Merci de prévoir ${cash} DH en espèces pour le livreur.` : ''} Le livreur vous appellera avant de passer.`,
    '',
    `السلام ${name} 🚚 الطلبية ديالك ${o.reference} خرجات للتوصيل!${cash ? ` عافاك وجد ${cash} درهم كاش لليفرور.` : ''} غادي يعيط ليك قبل ما يجي.`,
  ].join('\n');
}

const BUILDERS: Record<ContactKind, (o: Order) => string> = { confirm, reminder, shipping };

export const waMessage = (o: Order, kind: ContactKind) => BUILDERS[kind](o);

/** wa.me link opening the customer's chat with the message ready; '' if the number is unusable. */
export function waLinkFor(o: Order, kind: ContactKind): string {
  const to = waNumber(o.customer.phone);
  return to ? `https://wa.me/${to}?text=${encodeURIComponent(waMessage(o, kind))}` : '';
}

/** Hours a confirmation may stay unanswered before someone calls. */
export const CALL_AFTER_HOURS = 3;

export type FollowUp = 'todo' | 'waiting' | 'call' | 'edit' | null;

/**
 * Where a new order stands on the confirmation:
 *  - todo:    nothing sent yet → send the WhatsApp confirmation
 *  - waiting: sent less than 3 h ago → wait for the answer
 *  - call:    sent, no answer for 3 h (or automatic sending failed) → call
 *  - edit:    the customer tapped « Modifier » on the automatic message → call
 */
export function followUp(o: Order, now = Date.now()): FollowUp {
  if (o.status !== 'nouvelle') return null;
  const wa = o.whatsapp;
  if (wa?.editRequestedAt) return 'edit';
  const autoSent = wa && wa.status !== 'failed' && wa.status !== 'disabled' ? wa.at : '';
  const last = [o.contact?.confirm?.lastAt, o.contact?.reminder?.lastAt, autoSent]
    .filter(Boolean)
    .map((t) => new Date(t as string).getTime())
    .sort((a, b) => b - a)[0];
  if (!last) return wa?.status === 'failed' ? 'call' : 'todo';
  return now - last > CALL_AFTER_HOURS * 3_600_000 ? 'call' : 'waiting';
}
