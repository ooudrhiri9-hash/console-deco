#!/usr/bin/env node
/**
 * One-time WhatsApp setup through 360dialog (see docs/WHATSAPP-CONFIRMATION.md).
 *
 *   node scripts/whatsapp-setup.mjs webhook          register https://maisondeco.ma/api/webhooks/whatsapp
 *   node scripts/whatsapp-setup.mjs template         submit the confirmation template to Meta for approval
 *   node scripts/whatsapp-setup.mjs status           show the templates and their approval status
 *   node scripts/whatsapp-setup.mjs test 0612345678  send the template to a phone with a sample order
 *
 * Reads D360_API_KEY, WHATSAPP_WEBHOOK_SECRET and WHATSAPP_TEMPLATE_CONFIRM
 * from backend/.env (or the environment). Nothing here touches the orders.
 */
import { env } from '../src/env.js';
import {
  WEBHOOK_SECRET_HEADER, confirmationTemplate, d360, toWhatsAppNumber,
} from '../src/lib/whatsapp.js';

const { url, key, webhookSecret } = d360();
const TEMPLATE = env('WHATSAPP_TEMPLATE_CONFIRM', 'confirmation_commande_v2');
const WEBHOOK_URL = env('WHATSAPP_WEBHOOK_URL', 'https://maisondeco.ma/api/webhooks/whatsapp');

function fail(message) {
  console.error(`✗ ${message}`);
  process.exit(1);
}

async function call(method, path, body) {
  const res = await fetch(`${url}${path}`, {
    method,
    headers: { 'D360-API-KEY': key, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20_000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) fail(`${method} ${path} → HTTP ${res.status} ${JSON.stringify(data)}`);
  return data;
}

/**
 * The approved text the server fills in (lib/whatsapp.js, confirmationTemplate):
 * {{1}} first name · {{2}} reference · {{3}} products · {{4}} total · {{5}} address.
 * French and darija in one message; category Utility (an order update, no promotion).
 */
const TEMPLATE_BODY = [
  'Bonjour {{1}}, merci pour votre commande {{2}} chez Maison Déco.',
  'Articles : {{3}}',
  'Total : {{4}} DH, à payer à la livraison.',
  'Adresse de livraison : {{5}}',
  'Merci de confirmer votre commande.',
  '',
  'شكرا على الطلبية ديالك عند Maison Déco. عافاك أكد الطلبية باش نوجدوها ونصيفطوها ليك، ولا ضغط على تعديل إلا بغيتي تبدل العنوان ولا شي حاجة.',
].join('\n');

const SAMPLE = ['Sara', 'CMD-8F3K2Q', 'Tableau Visages × 1', '1 250', 'Casablanca — 12 rue des Fleurs, 3e étage'];

const commands = {
  async webhook() {
    if (!webhookSecret) fail('WHATSAPP_WEBHOOK_SECRET est vide : mettez une longue chaîne aléatoire dans backend/.env.');
    const data = await call('POST', '/v1/configs/webhook', {
      url: WEBHOOK_URL,
      headers: { [WEBHOOK_SECRET_HEADER]: webhookSecret },
    });
    console.log(`✓ Webhook enregistré : ${data.url || WEBHOOK_URL}`);
  },

  async template() {
    const data = await call('POST', '/message_templates', {
      name: TEMPLATE,
      language: 'fr',
      category: 'UTILITY',
      components: [
        { type: 'BODY', text: TEMPLATE_BODY, example: { body_text: [SAMPLE] } },
        {
          type: 'BUTTONS',
          buttons: [
            { type: 'QUICK_REPLY', text: 'Confirmer / تأكيد' },
            { type: 'QUICK_REPLY', text: 'Annuler / إلغاء' },
            { type: 'QUICK_REPLY', text: 'Modifier / تعديل' },
          ],
        },
      ],
    });
    console.log(`✓ Modèle « ${TEMPLATE} » envoyé à Meta : statut ${data.status || '?'} (id ${data.id || '?'}).`);
    console.log('  L’approbation prend de quelques minutes à 24 h. Vérifiez avec : node scripts/whatsapp-setup.mjs status');
  },

  async status() {
    const data = await call('GET', '/message_templates?limit=50');
    const list = data.waba_templates || data.data || [];
    if (!list.length) return console.log('Aucun modèle.');
    for (const t of list) {
      const reason = t.rejected_reason && t.rejected_reason !== 'NONE' ? ` — refus : ${t.rejected_reason}` : '';
      console.log(`${t.name === TEMPLATE ? '→' : ' '} ${t.name} [${t.language}] ${t.status}${reason}`);
    }
  },

  async test(phone) {
    const to = toWhatsAppNumber(phone);
    if (!to) fail('Numéro manquant ou non valide. Exemple : node scripts/whatsapp-setup.mjs test 0612345678');
    const order = {
      reference: 'CMD-TEST01',
      locale: 'fr',
      total: 1250,
      customer: { name: 'Test Maison', city: 'Casablanca', address: '12 rue des Fleurs, 3e étage' },
      items: [{ id: 'TST-1', name: 'Tableau Visages', qty: 1 }],
    };
    const data = await call('POST', '/messages', {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to,
      type: 'template',
      template: confirmationTemplate(order, { template: TEMPLATE, language: 'fr' }),
    });
    console.log(`✓ Message de test envoyé à ${to} (id ${data?.messages?.[0]?.id || '?'}).`);
    console.log('  Les boutons d’un test ne changent aucune commande (CMD-TEST01 n’existe pas).');
  },
};

const [name, ...args] = process.argv.slice(2);
if (!commands[name]) {
  console.log('Usage : node scripts/whatsapp-setup.mjs <webhook | template | status | test 06…>');
  process.exit(name ? 1 : 0);
}
if (!key) fail('D360_API_KEY est vide dans backend/.env.');
await commands[name](...args);
