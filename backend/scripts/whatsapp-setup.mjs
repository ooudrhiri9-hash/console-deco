#!/usr/bin/env node
/**
 * One-time WhatsApp setup (see docs/WHATSAPP-CONFIRMATION.md), for Meta direct
 * or 360dialog — whichever backend/.env is filled for.
 *
 *   node scripts/whatsapp-setup.mjs webhook          Meta: subscribe the app to the number's webhooks
 *                                                    360dialog: register https://maisondeco.ma/api/webhooks/whatsapp
 *   node scripts/whatsapp-setup.mjs template         submit the confirmation template to Meta for approval
 *   node scripts/whatsapp-setup.mjs status           show the number (Meta) and the templates' approval status
 *   node scripts/whatsapp-setup.mjs test 0612345678  send the template to a phone with a sample order
 *
 * Meta direct reads WHATSAPP_TOKEN, WHATSAPP_PHONE_NUMBER_ID and
 * WHATSAPP_BUSINESS_ACCOUNT_ID; 360dialog reads D360_API_KEY and
 * WHATSAPP_WEBHOOK_SECRET. Nothing here touches the orders.
 */
import { env } from '../src/env.js';
import {
  WEBHOOK_SECRET_HEADER, cloudApi, confirmationTemplate, d360, toWhatsAppNumber,
} from '../src/lib/whatsapp.js';

const api = cloudApi();
const TEMPLATE = env('WHATSAPP_TEMPLATE_CONFIRM', 'confirmation_commande_v2');
const WEBHOOK_URL = env('WHATSAPP_WEBHOOK_URL', 'https://maisondeco.ma/api/webhooks/whatsapp');

function fail(message) {
  console.error(`✗ ${message}`);
  process.exit(1);
}

async function call(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: { ...api.headers, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20_000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const where = url.replace(/access_token=[^&]+/, 'access_token=…');
    fail(`${method} ${where} → HTTP ${res.status} ${JSON.stringify(data.error || data)}`);
  }
  return data;
}

const needTemplates = () => {
  if (!api.templates) fail('WHATSAPP_BUSINESS_ACCOUNT_ID est vide : copiez l’ID du compte WhatsApp Business (WhatsApp → API Setup).');
  return api.templates;
};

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
    if (api.provider === 'meta') {
      if (!api.subscribedApps) needTemplates();
      if (!api.verifyToken) fail('WHATSAPP_VERIFY_TOKEN est vide : mettez une longue chaîne aléatoire dans backend/.env.');
      if (!api.appSecret) fail('WHATSAPP_APP_SECRET est vide : sans lui, les réponses des clients sont refusées (401).');
      await call('POST', api.subscribedApps);
      const { data = [] } = await call('GET', api.subscribedApps);
      console.log(`✓ Application abonnée aux webhooks du compte WhatsApp (${data.map((a) => a.whatsapp_business_api_data?.name || a.name || '?').join(', ')}).`);
      console.log('  Dans developers.facebook.com → votre app → WhatsApp → Configuration → Webhook :');
      console.log(`    URL de rappel : ${WEBHOOK_URL}`);
      console.log('    Jeton de vérification : la valeur de WHATSAPP_VERIFY_TOKEN');
      console.log('    Puis « Vérifier et enregistrer » et abonnez le champ « messages ».');
      return;
    }
    const { url, webhookSecret } = d360();
    if (!webhookSecret) fail('WHATSAPP_WEBHOOK_SECRET est vide : mettez une longue chaîne aléatoire dans backend/.env.');
    const data = await call('POST', `${url}/v1/configs/webhook`, {
      url: WEBHOOK_URL,
      headers: { [WEBHOOK_SECRET_HEADER]: webhookSecret },
    });
    console.log(`✓ Webhook enregistré : ${data.url || WEBHOOK_URL}`);
  },

  async template() {
    const data = await call('POST', needTemplates(), {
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
    if (api.phone) {
      const p = await call('GET', api.phone);
      console.log(`Numéro : ${p.display_phone_number} « ${p.verified_name} » — qualité ${p.quality_rating || '?'}, nom ${p.name_status || '?'}`);
    }
    const data = await call('GET', `${needTemplates()}?limit=50`);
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
    const data = await call('POST', api.messages, {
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
if (!api.ready) {
  fail(api.provider === 'meta'
    ? 'WHATSAPP_TOKEN ou WHATSAPP_PHONE_NUMBER_ID est vide dans backend/.env.'
    : 'D360_API_KEY est vide dans backend/.env.');
}
console.log(`(fournisseur : ${api.provider === 'meta' ? 'Meta en direct' : '360dialog'})`);
await commands[name](...args);
