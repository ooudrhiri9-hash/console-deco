/**
 * WhatsApp order confirmation, through the WhatsApp Cloud API.
 *
 * A new order triggers an approved template message with three quick-reply
 * buttons ("Confirmer" / "Annuler" / "Modifier"). The customer's tap comes
 * back on the webhook (routes/whatsapp.js) carrying a payload like
 * "CONFIRM:CMD-8F3K2Q", which moves the order to "confirmee" or "annulee", or
 * puts it on the call list ("EDIT:…": address or order to change).
 *
 * Two ways to reach the Cloud API, same message format:
 *  - "meta"      Meta directly: WHATSAPP_TOKEN + WHATSAPP_PHONE_NUMBER_ID,
 *                webhook signed with WHATSAPP_APP_SECRET.
 *  - "360dialog" Meta partner, needed to keep the number in the WhatsApp
 *                Business app on the phone ("coexistence"): D360_API_KEY.
 *                360dialog does not sign webhooks, so it sends back a secret
 *                header we set when registering the webhook
 *                (WHATSAPP_WEBHOOK_SECRET, see scripts/whatsapp-setup.mjs).
 * The provider is WHATSAPP_PROVIDER, or 360dialog as soon as D360_API_KEY is set.
 *
 * Everything here is optional: with no credentials the module is disabled,
 * orders are taken exactly as before, and the admin shows "WhatsApp non configuré".
 */
import crypto from 'node:crypto';
import { env } from '../env.js';

const config = () => {
  const d360Key = env('D360_API_KEY');
  return {
    provider: env('WHATSAPP_PROVIDER', d360Key ? '360dialog' : 'meta'),
    // Overridable only so tests can point at a fake Graph server.
    graph: env('WHATSAPP_GRAPH_URL', 'https://graph.facebook.com'),
    token: env('WHATSAPP_TOKEN'),
    phoneNumberId: env('WHATSAPP_PHONE_NUMBER_ID'),
    // WhatsApp Business Account ID: only the setup script needs it (templates, webhook subscription).
    wabaId: env('WHATSAPP_BUSINESS_ACCOUNT_ID'),
    appSecret: env('WHATSAPP_APP_SECRET'),
    verifyToken: env('WHATSAPP_VERIFY_TOKEN'),
    version: env('WHATSAPP_API_VERSION', 'v23.0'),
    d360Key,
    d360Url: env('D360_BASE_URL', 'https://waba-v2.360dialog.io').replace(/\/+$/, ''),
    webhookSecret: env('WHATSAPP_WEBHOOK_SECRET'),
    template: env('WHATSAPP_TEMPLATE_CONFIRM', 'confirmation_commande_v2'),
    // Languages the template was approved in, e.g. "fr,en". The first is the fallback.
    languages: env('WHATSAPP_TEMPLATE_LANGS', 'fr').split(',').map((s) => s.trim()).filter(Boolean),
  };
};

export const whatsappProvider = () => config().provider;

export const whatsappEnabled = () => {
  const c = config();
  return c.provider === '360dialog' ? Boolean(c.d360Key) : Boolean(c.token && c.phoneNumberId);
};

export const verifyToken = () => config().verifyToken;

/** 360dialog's endpoint and key, for the setup script. */
export const d360 = () => {
  const c = config();
  return { url: c.d360Url, key: c.d360Key, webhookSecret: c.webhookSecret };
};

/**
 * Where the setup script sends its calls, for either provider. Meta needs the
 * business account (WABA) ID for templates; 360dialog knows it from the key.
 */
export const cloudApi = () => {
  const c = config();
  if (c.provider === '360dialog') {
    return {
      provider: c.provider,
      ready: Boolean(c.d360Key),
      headers: { 'D360-API-KEY': c.d360Key },
      messages: `${c.d360Url}/messages`,
      templates: c.d360Key ? `${c.d360Url}/message_templates` : '',
    };
  }
  const base = `${c.graph}/${c.version}`;
  return {
    provider: c.provider,
    ready: Boolean(c.token && c.phoneNumberId),
    headers: { Authorization: `Bearer ${c.token}` },
    messages: `${base}/${c.phoneNumberId}/messages`,
    templates: c.wabaId ? `${base}/${c.wabaId}/message_templates` : '',
    subscribedApps: c.wabaId ? `${base}/${c.wabaId}/subscribed_apps` : '',
    phone: `${base}/${c.phoneNumberId}?fields=display_phone_number,verified_name,quality_rating,code_verification_status,name_status`,
    verifyToken: c.verifyToken,
    appSecret: c.appSecret,
  };
};

/** Name of the header 360dialog sends back on every webhook call. */
export const WEBHOOK_SECRET_HEADER = 'x-maisondeco-secret';

const sameSecret = (given, expected) =>
  typeof given === 'string' && given.length === expected.length
  && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected));

/**
 * Is this webhook call really from our provider? Meta signs the raw body;
 * 360dialog echoes the secret header we registered.
 */
export function authenticWebhook(req) {
  const c = config();
  if (c.provider === '360dialog') {
    return Boolean(c.webhookSecret) && sameSecret(req.get(WEBHOOK_SECRET_HEADER), c.webhookSecret);
  }
  return validSignature(req.rawBody, req.get('x-hub-signature-256'));
}

/**
 * Moroccan numbers to the international digits WhatsApp expects.
 *   06 12 34 56 78 → 212612345678
 *   +212 6…, 00212 6… → 212612345678
 * Anything already international (another country code) is kept as digits.
 * Returns '' when the number cannot be a mobile.
 */
export function toWhatsAppNumber(raw) {
  let d = String(raw ?? '').replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  if (d.length === 10 && d.startsWith('0')) d = `212${d.slice(1)}`;
  if (d.length === 9 && /^[5-7]/.test(d)) d = `212${d}`;
  return d.length >= 11 && d.length <= 15 ? d : '';
}

/** Constant-time check of Meta's X-Hub-Signature-256 header against the raw body. */
export function validSignature(rawBody, header) {
  const secret = config().appSecret;
  if (!secret || !rawBody || !header?.startsWith('sha256=')) return false;
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  const given = header.slice(7);
  return given.length === expected.length
    && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}

async function graph(body) {
  const c = config();
  // Same Cloud API body either way; only the address and the key differ.
  const [url, auth] = c.provider === '360dialog'
    ? [`${c.d360Url}/messages`, { 'D360-API-KEY': c.d360Key }]
    : [`${c.graph}/${c.version}/${c.phoneNumberId}/messages`, { Authorization: `Bearer ${c.token}` }];
  const res = await fetch(url, {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', ...body }),
    signal: AbortSignal.timeout(15_000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = data?.error;
    throw new Error(err ? `${err.code ?? res.status} ${err.message}` : `HTTP ${res.status}`);
  }
  return data;
}

// « 4 450 », as on the site. fr-MA would print « 4.450 », read as 4,45 DH;
// the narrow no-break space of fr-FR becomes a plain one for the template.
const money = (n) => new Intl.NumberFormat('fr-FR').format(n).replace(/[  ]/g, ' ');

/**
 * A template variable: Meta rejects newlines, tabs and runs of spaces, and
 * caps the length. Long values are cut on a word with an ellipsis.
 */
export function templateText(value, max = 120) {
  const s = String(value ?? '').replace(/[\r\n\t]+/g, ' ').replace(/ {2,}/g, ' ').trim();
  if (s.length <= max) return s || '—';
  return `${s.slice(0, max - 1).replace(/\s+\S*$/, '')}…`;
}

/** « Console Couronne × 1, Tableau Visages × 2 » — what the customer is confirming. */
export function itemsSummary(order, locale = 'fr') {
  const name = (i) => (typeof i.name === 'string' ? i.name : i.name?.[locale] || i.name?.fr || i.id);
  return templateText((order.items || []).map((i) => `${name(i)} × ${i.qty}`).join(', '), 140);
}

/** « Casablanca — 12 rue des Fleurs, 3e étage » — so the customer checks it. */
export const addressLine = (order) =>
  templateText([order.customer?.city, order.customer?.address].filter(Boolean).join(' — '), 120);

/**
 * The confirmation template. Its approved text (scripts/whatsapp-setup.mjs)
 * is French and darija in one message — the same pair the best ads use —
 * so no language has to be guessed for the customer:
 *   {{1}} first name · {{2}} reference · {{3}} products · {{4}} total in DH · {{5}} address
 * Buttons 0, 1, 2 are quick replies (confirm, cancel, change); their payload is
 * set per message so the webhook knows which order the tap belongs to.
 */
export function confirmationTemplate(order, { template, language }) {
  const firstName = templateText(String(order.customer?.name || '').split(/\s+/)[0] || 'Client', 40);
  const button = (index, action) => ({
    type: 'button', sub_type: 'quick_reply', index: String(index),
    parameters: [{ type: 'payload', payload: `${action}:${order.reference}` }],
  });
  return {
    name: template,
    language: { code: language },
    components: [
      {
        type: 'body',
        parameters: [
          { type: 'text', text: firstName },
          { type: 'text', text: order.reference },
          { type: 'text', text: itemsSummary(order, order.locale) },
          { type: 'text', text: money(order.total) },
          { type: 'text', text: addressLine(order) },
        ],
      },
      button(0, 'CONFIRM'),
      button(1, 'CANCEL'),
      button(2, 'EDIT'),
    ],
  };
}

/**
 * Sends the confirmation template for one order.
 * @returns the `whatsapp` sub-document to store on the order
 */
export async function sendOrderConfirmation(order) {
  const now = new Date().toISOString();
  if (!whatsappEnabled()) return { status: 'disabled', at: now };

  const to = toWhatsAppNumber(order.customer?.phone);
  if (!to) return { status: 'failed', at: now, error: 'Numéro non valide pour WhatsApp' };

  const { template, languages } = config();
  const language = languages.includes(order.locale) ? order.locale : languages[0] || 'fr';

  try {
    const data = await graph({
      to,
      type: 'template',
      template: confirmationTemplate(order, { template, language }),
    });
    return { status: 'sent', at: now, to, messageId: data?.messages?.[0]?.id || '' };
  } catch (e) {
    console.error('[whatsapp] %s — envoi échoué : %s', order.reference, e.message);
    return { status: 'failed', at: now, to, error: e.message.slice(0, 300) };
  }
}

/**
 * Free-form reply. Only allowed inside the 24 h window opened by the
 * customer's own message — which a button tap is, so the acknowledgement
 * after a confirmation always qualifies.
 */
export async function sendText(to, text) {
  if (!whatsappEnabled()) return null;
  try {
    return await graph({ to, type: 'text', text: { body: text, preview_url: false } });
  } catch (e) {
    console.error('[whatsapp] réponse à %s échouée : %s', to, e.message);
    return null;
  }
}

/**
 * Customer-facing acknowledgements. French and darija together, like the
 * template; English for orders placed on /en.
 */
export const REPLIES = {
  confirmed: {
    fr: (ref) => `Merci ! Votre commande ${ref} est confirmée ✅ Nous vous préviendrons dès son expédition.\n\nشكرا! الطلبية ديالك ${ref} تأكدات ✅ غادي نعلموك ملي تخرج للتوصيل.`,
    en: (ref) => `Thank you! Your order ${ref} is confirmed. We will let you know as soon as it ships.`,
  },
  cancelled: {
    fr: (ref) => `Votre commande ${ref} a bien été annulée. N'hésitez pas à nous écrire si vous changez d'avis.\n\nالطلبية ديالك ${ref} تلغات. إلا بدلتي رأيك، كتب لينا هنا.`,
    en: (ref) => `Your order ${ref} has been cancelled. Feel free to message us if you change your mind.`,
  },
  edit: {
    fr: (ref) => `C'est noté pour la commande ${ref}. Écrivez-nous ici ce qu'il faut changer (adresse, quantité, produit…), ou nous vous appelons très vite.\n\nمزيان، كتب لينا هنا شنو بغيتي تبدل (العنوان، الكمية، المنتوج…) ولا غادي نعيطو ليك قريب.`,
    en: (ref) => `Noted for order ${ref}. Tell us here what to change (address, quantity, product…), or we will call you shortly.`,
  },
  already: {
    fr: (ref, label) => `Votre commande ${ref} est déjà ${label}. Pour toute modification, répondez à ce message.\n\nالطلبية ديالك ${ref} ديجا ${label}. إلا بغيتي تبدل شي حاجة، جاوبنا هنا.`,
    en: (ref, label) => `Your order ${ref} is already ${label}. To change anything, just reply to this message.`,
  },
};

export const STATE_LABEL = {
  fr: { confirmee: 'confirmée', expediee: 'expédiée', livree: 'livrée', annulee: 'annulée' },
  en: { confirmee: 'confirmed', expediee: 'shipped', livree: 'delivered', annulee: 'cancelled' },
};
