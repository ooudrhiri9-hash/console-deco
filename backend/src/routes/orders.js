import { Router } from 'express';
import { requireAdmin, throttle } from '../auth.js';
import { store } from '../store/index.js';
import { buildOrder, priceItems, STATUSES } from '../lib/order.js';
import {
  clientEditBlocked, editKey, editPatch, editTotals, keepAgreedPrices, publicOrder, validEditKey,
} from '../lib/orderEdit.js';
import { clean, int, reference } from '../lib/text.js';
import { readSettings } from '../lib/settings.js';
import { sendOrderConfirmation, whatsappEnabled } from '../lib/whatsapp.js';
import { capiEnabled, purchaseEvent, sendEvent } from '../lib/capi.js';
import { fbId, LEAD_REF } from './leads.js';
import {
  createPickup, deleteParcel, forcelogCities, forcelogEnabled, parcelLabel, parcelStatus, suggestCity,
} from '../lib/forcelog.js';
import {
  clientKey, createParcels, groupOf, groupOrders, hasParcel, livingParcels, NOT_PICKED_UP, parcelsOf, sameClientOrders,
  withOrderLock, withOrderLocks,
} from '../lib/parcels.js';

/** Public: the checkout form only. */
export const orderRoutes = Router();

/** Admin: mounted under /api/admin, so every back-office URL shares one prefix. */
export const adminOrderRoutes = Router();

/**
 * Public checkout. The body is treated as untrusted: only the product
 * references and quantities survive, every price is read back from the
 * catalogue in buildOrder().
 */
orderRoutes.post('/orders', throttle({ tries: 6, windowMs: 60_000 }), async (req, res) => {
  try {
    const [catalogue, settings] = await Promise.all([store.products.all(), readSettings()]);
    const { error, order } = buildOrder(req.body, catalogue, settings);
    if (error) {
      res.status(400).json({ error });
      return;
    }

    // Meta's browser ids, read by the shop from its cookies. Kept on the order
    // so the server-side Purchase matches the same visitor as the pixel.
    const t = req.body?.tracking || {};
    order.tracking = {
      fbp: fbId(t.fbp),
      fbc: fbId(t.fbc),
      pageUrl: /^https:\/\/(www\.)?maisondeco\.ma\//.test(String(t.pageUrl || '')) ? clean(t.pageUrl, 300) : '',
    };

    const saved = await store.orders.create(order);
    console.log('[order] %s — %s — %d DH', saved.reference, saved.customer.name, saved.total);

    // The shop is told the reference and the total the server actually
    // charged, so a stale cart price is corrected on the confirmation screen.
    res.status(201).json({
      ok: true,
      reference: saved.reference,
      total: saved.total,
      shipping: saved.shipping,
      quoteOnly: saved.quoteOnly,
      rejected: saved.rejected,
    });

    // After the response: the customer never waits on Meta. A quote has no
    // price to confirm yet — the workshop calls first, then sends it by hand.
    // A quote has no value yet, and Meta requires one on a Purchase.
    if (!saved.quoteOnly) {
      await sendPurchase(saved, { source: 'website', ip: req.ip, userAgent: req.get('user-agent') });
      await notifyWhatsApp(saved);
    }
  } catch (e) {
    console.error('[orders POST]', e);
    if (!res.headersSent) res.status(500).json({ error: 'Erreur serveur' });
  }
});

/**
 * Public, with the order's personal key (?cle=…): the customer's
 * « Modifier ma commande » page. GET reads the order, POST …/quote prices the
 * changes, PUT saves them. Allowed while the order is « nouvelle » or
 * « confirmée » and no Forcelog parcel exists. A change sends the order back to
 * « nouvelle » and flags it (`clientEditedAt`): the workshop confirms the new
 * total before shipping.
 */
async function orderForKey(req, res) {
  const order = await store.orders.get(clean(req.params.reference, 20).toUpperCase());
  if (!order || !validEditKey(order.reference, req.query.cle)) {
    res.status(404).json({ error: 'Lien invalide ou expiré.' });
    return null;
  }
  return order;
}

orderRoutes.get('/orders/:reference/edit', throttle({ tries: 30, windowMs: 60_000 }), async (req, res) => {
  try {
    const order = await orderForKey(req, res);
    if (order) res.json({ order: publicOrder(order) });
  } catch (e) {
    console.error('[order edit GET]', e);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

/** The new totals, computed exactly as the save will compute them. */
orderRoutes.post('/orders/:reference/edit/quote', throttle({ tries: 60, windowMs: 60_000 }), async (req, res) => {
  try {
    const order = await orderForKey(req, res);
    if (!order) return;
    const [catalogue, settings] = await Promise.all([store.products.all(), readSettings()]);
    const fresh = priceItems(req.body?.items, catalogue);
    if (fresh.error) return void res.status(400).json({ error: fresh.error });
    const priced = keepAgreedPrices(fresh, order);
    res.json({ ...editTotals(priced.items, order, settings), quoteOnly: priced.quoteOnly, rejected: priced.rejected });
  } catch (e) {
    console.error('[order edit quote]', e);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// Same lock as the Forcelog buttons: a parcel can't be created from the old
// version of the order while the customer is saving the new one.
orderRoutes.put('/orders/:reference/edit', throttle({ tries: 10, windowMs: 60_000 }), (req, res) => withOrderLock(clean(req.params.reference, 20).toUpperCase(), async () => {
  try {
    const order = await orderForKey(req, res);
    if (!order) return;
    if (clientEditBlocked(order)) {
      return void res.status(409).json({ error: 'Cette commande ne peut plus être modifiée en ligne : contactez-nous sur WhatsApp.', order: publicOrder(order) });
    }
    const [catalogue, settings] = await Promise.all([store.products.all(), readSettings()]);
    const result = editPatch(order, req.body, catalogue, settings);
    if (result.error) return void res.status(400).json({ error: result.error });
    const updated = await store.orders.update(order.reference, result.patch);
    console.log('[order] %s modifiée par le client — %d → %d DH', order.reference, order.total, updated.total);
    res.json({ ok: true, order: publicOrder(updated) });
  } catch (e) {
    console.error('[order edit PUT]', e);
    res.status(500).json({ error: 'Erreur serveur' });
  }
}));

/**
 * Sends the order to Meta's Conversions API and records the outcome on the
 * order (`capi.purchase`). Never throws.
 */
async function sendPurchase(order, options) {
  try {
    const purchase = await sendEvent(purchaseEvent(order, options));
    if (purchase.status === 'failed') console.error('[capi] %s — %s', order.reference, purchase.error);
    return await store.orders.update(order.reference, { capi: { ...(order.capi || {}), purchase } });
  } catch (e) {
    console.error('[capi] %s', order.reference, e);
    return null;
  }
}

/** A WhatsApp sale reaches Meta once, when it is delivered — i.e. paid. */
const shouldReportChatSale = (order) =>
  order.channel === 'whatsapp' && order.status === 'livree' && order.capi?.purchase?.status !== 'sent';

/**
 * Admin: record a sale closed on WhatsApp.
 *
 * The chat carries « [Réf. MD-XXXX] » when the customer came from a button on
 * the site; that reference pulls the visitor's Meta ids from the click.
 */
adminOrderRoutes.post('/orders/whatsapp', requireAdmin, async (req, res) => {
  try {
    const b = req.body || {};
    const c = b.customer || {};
    const customer = {
      name: clean(c.name, 120),
      phone: clean(c.phone, 40),
      email: '',
      city: clean(c.city, 80),
      address: clean(c.address, 400),
      notes: '',
    };
    if (!customer.name) return void res.status(400).json({ error: 'Le nom est obligatoire.' });
    if (customer.phone.replace(/\D/g, '').length < 9) {
      return void res.status(400).json({ error: 'Numéro de téléphone invalide.' });
    }
    const description = clean(b.description, 300);
    if (!description) return void res.status(400).json({ error: 'Décrivez ce qui a été commandé.' });
    const qty = int(b.qty, { min: 1, max: 99, fallback: 1 });
    const total = int(b.total, { min: 0, max: 1_000_000, fallback: 0 });
    if (!total) return void res.status(400).json({ error: 'Le montant est obligatoire.' });

    // Accepts « MD-7K2M », « Réf. MD-7K2M » or « [Réf. MD-7K2M] » pasted from the chat.
    const leadRef = (clean(b.leadRef, 30).toUpperCase().match(/MD-[A-Z0-9]{4}/) || [''])[0];
    if (clean(b.leadRef, 30) && !LEAD_REF.test(leadRef)) {
      return void res.status(400).json({ error: 'Référence WhatsApp invalide (format MD-XXXX).' });
    }
    const lead = leadRef ? await store.leads.get(leadRef) : null;

    const status = b.status === 'livree' ? 'livree' : 'confirmee';
    const now = new Date().toISOString();
    const order = {
      reference: reference('WA'),
      locale: 'fr',
      channel: 'whatsapp',
      customer,
      items: [{
        id: 'WHATSAPP',
        slug: '',
        name: { fr: description, en: description },
        qty,
        price: Math.round(total / qty),
        lineTotal: total,
      }],
      subtotal: total,
      shipping: 0,
      total,
      payment: 'cod',
      quoteOnly: false,
      rejected: [],
      status,
      adminNote: clean(b.adminNote, 1000),
      ...(leadRef ? { leadRef } : {}),
      tracking: lead ? { fbp: lead.fbp || '', fbc: lead.fbc || '', pageUrl: lead.page || '' } : {},
      createdAt: now,
      updatedAt: now,
    };

    let saved = await store.orders.create(order);
    console.log('[order] %s — WhatsApp — %d DH%s', saved.reference, saved.total, lead ? ` — réf. ${leadRef}` : '');
    if (shouldReportChatSale(saved)) {
      saved = (await sendPurchase(saved, { source: 'chat', eventTime: now })) || saved;
    }
    res.status(201).json({
      ok: true,
      order: saved,
      lead: leadRef ? { found: Boolean(lead), fromMetaAd: Boolean(lead?.fbc) } : null,
      capiEnabled: capiEnabled(),
    });
  } catch (e) {
    console.error('[orders WhatsApp POST]', e);
    if (!res.headersSent) res.status(500).json({ error: 'Erreur serveur' });
  }
});

/** Meta accepts website events up to 7 days after they happened. */
const META_MAX_AGE_MS = 7 * 24 * 3600 * 1000;

/**
 * A website order that never reached Meta from the server (tracking was off,
 * or the call failed) can be sent again while Meta still accepts it. Same
 * event_id as the browser pixel, so Meta keeps a single purchase.
 */
const canResendWebsiteSale = (order) =>
  order.channel !== 'whatsapp' &&
  order.status !== 'annulee' &&
  !order.quoteOnly &&
  order.total > 0 &&
  order.capi?.purchase?.status !== 'sent' &&
  Date.now() - new Date(order.createdAt).getTime() < META_MAX_AGE_MS - 60_000;

/** Admin: send a sale to Meta that the server could not send at the time. */
adminOrderRoutes.post('/orders/:reference/meta', requireAdmin, async (req, res) => {
  try {
    const order = await store.orders.get(req.params.reference);
    if (!order) return void res.status(404).json({ error: 'Commande introuvable' });
    if (canResendWebsiteSale(order)) {
      const updated = await sendPurchase(order, { source: 'website', eventTime: order.createdAt });
      return void res.json({ ok: updated?.capi?.purchase?.status === 'sent', order: updated || order });
    }
    if (!shouldReportChatSale(order)) {
      return void res.status(400).json({
        error: 'Seule une vente WhatsApp livrée, ou une commande du site de moins de 7 jours, pas encore envoyée, peut partir chez Meta.',
      });
    }
    const updated = await sendPurchase(order, { source: 'chat', eventTime: new Date() });
    res.json({ ok: updated?.capi?.purchase?.status === 'sent', order: updated || order });
  } catch (e) {
    console.error('[order meta]', e);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

/** Sends the confirmation template and records the outcome on the order. */
async function notifyWhatsApp(order) {
  try {
    const whatsapp = await sendOrderConfirmation(order);
    return await store.orders.update(order.reference, { whatsapp });
  } catch (e) {
    console.error('[whatsapp] %s', order.reference, e);
    return null;
  }
}

/** Admin: (re)send the WhatsApp confirmation, e.g. after fixing the phone number. */
adminOrderRoutes.post('/orders/:reference/whatsapp', requireAdmin, async (req, res) => {
  try {
    const order = await store.orders.get(req.params.reference);
    if (!order) {
      res.status(404).json({ error: 'Commande introuvable' });
      return;
    }
    if (!whatsappEnabled()) {
      res.status(400).json({ error: 'WhatsApp n\'est pas configuré sur le serveur.' });
      return;
    }
    if (order.status !== 'nouvelle') {
      res.status(400).json({ error: 'Seule une commande « nouvelle » peut être confirmée par WhatsApp.' });
      return;
    }
    const updated = await notifyWhatsApp(order);
    if (updated?.whatsapp?.status === 'failed') {
      res.status(502).json({ error: `Envoi WhatsApp échoué : ${updated.whatsapp.error}`, order: updated });
      return;
    }
    res.json({ ok: true, order: updated });
  } catch (e) {
    console.error('[order whatsapp]', e);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

/**
 * Admin: « Envoyer à Forcelog » — creates the parcel for a CONFIRMED order,
 * stores the tracking number and moves the order to « expédiée ». Above 2500 DH
 * the amount is split over several tickets (lib/parcels.js).
 * Body (optional): { city, with } — the city as Forcelog spells it, when the
 * customer's spelling was refused; `with`: references of the same customer's
 * other orders, sent in the same parcel (one delivery fee). The address is the
 * one of the order in the URL.
 */
const sendReferences = (req) => [...new Set([
  req.params.reference,
  ...(Array.isArray(req.body?.with) ? req.body.with : []).slice(0, 20).map((r) => clean(r, 20).toUpperCase()).filter(Boolean),
])];

adminOrderRoutes.post('/orders/:reference/forcelog', requireAdmin, (req, res) => withOrderLocks(sendReferences(req), async () => {
  try {
    const references = sendReferences(req);
    const orders = [];
    for (const reference of references) orders.push(await store.orders.get(reference));
    const [order] = orders;
    if (!order) return void res.status(404).json({ error: 'Commande introuvable' });
    for (const [k, o] of orders.entries()) {
      const which = references.length > 1 ? `${references[k]} : ` : '';
      if (!o) return void res.status(404).json({ error: `${which}commande introuvable.` });
      if (o.forcelog?.trackingNumber) {
        return void res.status(400).json({ error: `${which}Déjà envoyée à Forcelog (${o.forcelog.trackingNumber}).` });
      }
      if (o.status !== 'confirmee') {
        return void res.status(400).json({ error: `${which}Seule une commande « confirmée » peut être envoyée à Forcelog.` });
      }
      if (o.quoteOnly || !(o.total > 0)) {
        return void res.status(400).json({ error: `${which}Commande sans prix (devis) : fixez le prix avant l’envoi.` });
      }
      if (k && (!clientKey(o) || clientKey(o) !== clientKey(order))) {
        return void res.status(400).json({ error: `${which}ce n’est pas le même client (téléphone différent).` });
      }
    }
    if (!forcelogEnabled()) {
      return void res.status(400).json({ error: 'Forcelog n’est pas configuré sur le serveur (FORCELOG_API_KEY manquant).' });
    }

    const city = clean(req.body?.city, 50);
    const now = new Date().toISOString();
    try {
      const whole = groupOrders(orders);
      const { parcels, cityName } = await createParcels(whole, { city });
      const saved = [];
      for (const { reference } of orders) {
        saved.push(await store.orders.update(reference, {
          status: 'expediee',
          forcelog: {
            trackingNumber: parcels[0].trackingNumber, cityName, city: city || order.customer.city, sentAt: now, history: [],
            ...(parcels.length > 1 ? { parcels } : {}),
            ...(references.length > 1 ? { group: references, cod: whole.total } : {}),
          },
          updatedAt: now,
        }));
      }
      const [updated] = saved;
      console.log('[forcelog] %s → colis %s', references.join(' + '), parcels.map((p) => `${p.trackingNumber} (${p.cod} DH)`).join(' + '));
      res.json({ ok: true, order: updated });
    } catch (e) {
      const error = clean(e.message, 300);
      // A first ticket that could not be deleted stays on the order: it blocks
      // a second send until « Annuler » removes it.
      const left = e.left?.length
        ? { trackingNumber: e.left[0].trackingNumber, cityName: e.cityName, parcels: e.left, incomplete: true, problem: true, sentAt: now }
        : {};
      const updated = await store.orders.update(order.reference, {
        forcelog: { ...(order.forcelog || {}), ...left, error, failedAt: now },
      });
      console.error('[forcelog] %s — %s', order.reference, error);
      res.status(502).json({ error, order: updated });
    }
  } catch (e) {
    console.error('[order forcelog]', e);
    res.status(500).json({ error: 'Erreur serveur' });
  }
}));

/** Admin: Forcelog's city list + the best match for this order (pre-fills the box). */
adminOrderRoutes.get('/orders/:reference/forcelog/cities', requireAdmin, async (req, res) => {
  try {
    const order = await store.orders.get(req.params.reference);
    if (!order) return void res.status(404).json({ error: 'Commande introuvable' });
    if (!forcelogEnabled()) return void res.json({ cities: [], suggestion: null });
    try {
      const [cities, suggestion] = await Promise.all([forcelogCities(), suggestCity(order.customer)]);
      res.json({ cities: cities.map((c) => c.name), suggestion: suggestion?.name || null });
    } catch (e) {
      res.status(502).json({ error: clean(e.message, 300) });
    }
  } catch (e) {
    console.error('[order forcelog cities]', e);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

/** Admin: a parcel's label (PDF, base64) for printing. ?code= picks one of several tickets. */
adminOrderRoutes.get('/orders/:reference/forcelog/label', requireAdmin, async (req, res) => {
  try {
    const order = await store.orders.get(req.params.reference);
    const wanted = clean(req.query.code, 40);
    const code = wanted ? (hasParcel(order, wanted) && wanted) : order?.forcelog?.trackingNumber;
    if (!code) return void res.status(404).json({ error: 'Pas de colis Forcelog pour cette commande.' });
    try {
      res.json({ ok: true, trackingNumber: code, pdf: await parcelLabel(code) });
    } catch (e) {
      res.status(502).json({ error: clean(e.message, 300) });
    }
  } catch (e) {
    console.error('[order forcelog label]', e);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

/**
 * A parcel created by the API that nobody asked Forcelog to collect yet:
 * still « Nouveau colis » (or no status received) and no pickup requested.
 */
const awaitingPickup = (o) => Boolean(o.forcelog?.trackingNumber)
  && !o.forcelog.pickupRequestedAt
  && ['', 'NEW_PARCEL'].includes(o.forcelog.parcelStatus || '')
  && !['annulee', 'livree'].includes(o.status);

/** Admin: parcels waiting for a pickup request, and whether one can be made. */
adminOrderRoutes.get('/forcelog/pickup', requireAdmin, async (req, res) => {
  try {
    const [orders, settings] = await Promise.all([store.orders.all(), readSettings()]);
    const p = settings.pickup || {};
    res.json({
      enabled: forcelogEnabled(),
      configured: Boolean(p.city && p.address && p.phone),
      pickup: { city: p.city || '', address: p.address || '' },
      waiting: orders.filter(awaitingPickup).map((o) => ({
        reference: o.reference, trackingNumber: o.forcelog.trackingNumber, city: o.forcelog.cityName || o.forcelog.city || '',
      })),
    });
  } catch (e) {
    console.error('[forcelog pickup GET]', e);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

/**
 * Admin: « Demander un ramassage » — one courier visit for every parcel
 * waiting at the pickup address (Réglages). Refused when no parcel waits, so a
 * second click does not book a second visit. Body: { comment?, stickers? }.
 */
adminOrderRoutes.post('/forcelog/pickup', requireAdmin, async (req, res) => {
  try {
    if (!forcelogEnabled()) return void res.status(400).json({ error: 'Forcelog n’est pas configuré sur le serveur.' });
    const waiting = (await store.orders.all()).filter(awaitingPickup);
    if (!waiting.length) return void res.status(400).json({ error: 'Aucun colis en attente de ramassage.' });
    const { pickup } = await readSettings();
    try {
      await createPickup(pickup, { comment: clean(req.body?.comment, 100), stickers: req.body?.stickers !== false });
    } catch (e) {
      return void res.status(502).json({ error: clean(e.message, 300) });
    }
    const now = new Date().toISOString();
    const updated = [];
    for (const o of waiting) {
      updated.push(await store.orders.update(o.reference, { forcelog: { ...o.forcelog, pickupRequestedAt: now } }));
    }
    console.log('[forcelog] ramassage demandé — %d colis (%s)', waiting.length, waiting.map((o) => o.reference).join(', '));
    res.json({ ok: true, count: waiting.length, orders: updated.filter(Boolean) });
  } catch (e) {
    console.error('[forcelog pickup]', e);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

/**
 * Admin: « Annuler le colis Forcelog ». Only while Forcelog has not picked the
 * parcel up (status re-read from Forcelog, not trusted from our copy). The
 * order's tickets go together: all of them, or none if one has left. The
 * order goes back to « confirmée » so it can be corrected and sent again; the
 * cancelled parcel is kept in `forcelogCancelled`. Orders sharing the parcel
 * all go back together.
 */
async function cancelParcels(req, res, references) {
  try {
    const order = await store.orders.get(req.params.reference);
    if (!order) return void res.status(404).json({ error: 'Commande introuvable' });
    if (groupOf(order).join() !== references.join()) {
      return void res.status(409).json({ error: 'Cette commande vient de changer. Actualisez la page.' });
    }
    const parcels = livingParcels(order);
    const others = [];
    for (const reference of references.filter((r) => r !== order.reference)) {
      const o = await store.orders.get(reference);
      if (o && hasParcel(o, order.forcelog?.trackingNumber)) others.push(o);
    }
    if (!parcels.length) return void res.status(400).json({ error: 'Cette commande n’a pas de colis Forcelog.' });

    for (const { trackingNumber: code } of parcels) {
      let current;
      try {
        current = await parcelStatus(code);
      } catch (e) {
        return void res.status(502).json({ error: `Statut du colis illisible chez Forcelog : ${clean(e.message, 200)}` });
      }
      if (current && !NOT_PICKED_UP.includes(current.status)) {
        return void res.status(400).json({
          error: `Le colis ${code} est déjà « ${current.label || current.status} » chez Forcelog : il ne peut plus être annulé ici. Contactez Forcelog.`,
        });
      }
    }

    const gone = new Set();
    for (const { trackingNumber: code } of parcels) {
      try {
        await deleteParcel(code);
        gone.add(code);
      } catch (e) {
        let error = clean(e.message, 300);
        let saved;
        if (gone.size) {
          // Half cancelled: remembered, so that trying again only deletes the rest.
          error = `Ticket ${[...gone].join(', ')} annulé, mais pas ${code} — ${error}. Réessayez « Annuler ».`;
          const half = (o) => store.orders.update(o.reference, {
            forcelog: {
              ...o.forcelog,
              problem: true,
              parcels: parcelsOf(o).map((p) => (gone.has(p.trackingNumber) ? { ...p, cancelled: true } : p)),
            },
          });
          saved = await half(order);
          for (const o of others) await half(o);
        }
        return void res.status(502).json({ error, order: saved });
      }
    }
    const now = new Date().toISOString();
    const back = (o) => store.orders.update(o.reference, {
      status: 'confirmee',
      forcelog: null,
      forcelogCancelled: [...(o.forcelogCancelled || []), { ...o.forcelog, cancelledAt: now }],
      updatedAt: now,
    });
    const updated = await back(order);
    for (const o of others) await back(o);
    console.log('[forcelog] %s colis %s annulé', references.join(' + '), [...gone].join(' + '));
    res.json({ ok: true, order: updated });
  } catch (e) {
    console.error('[order forcelog cancel]', e);
    res.status(500).json({ error: 'Erreur serveur' });
  }
}
adminOrderRoutes.post('/orders/:reference/forcelog/cancel', requireAdmin, async (req, res) => {
  try {
    const order = await store.orders.get(req.params.reference);
    if (!order) return void res.status(404).json({ error: 'Commande introuvable' });
    const references = groupOf(order);
    await withOrderLocks(references, () => cancelParcels(req, res, references));
  } catch (e) {
    console.error('[order forcelog cancel]', e);
    if (!res.headersSent) res.status(500).json({ error: 'Erreur serveur' });
  }
});

adminOrderRoutes.get('/orders', requireAdmin, async (req, res) => {
  try {
    const status = clean(req.query.status, 20);
    const search = clean(req.query.q, 80).toLowerCase();

    let orders = (await store.orders.all())
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    // Before the filters: the customer's other orders count even when hidden.
    const sameClient = sameClientOrders(orders);

    if (STATUSES.includes(status)) orders = orders.filter((o) => o.status === status);
    if (search) {
      orders = orders.filter((o) => [o.reference, o.customer?.name, o.customer?.phone, o.customer?.city]
        .some((v) => String(v ?? '').toLowerCase().includes(search)));
    }

    // The key of each customer's « Modifier ma commande » link (website orders only).
    res.json({
      orders: orders.map((o) => ({
        ...o,
        ...(o.channel === 'whatsapp' ? {} : { editKey: editKey(o.reference) }),
        ...(sameClient.has(o.reference) ? { sameClient: sameClient.get(o.reference) } : {}),
      })),
      statuses: STATUSES,
    });
  } catch (e) {
    console.error('[orders GET]', e);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

adminOrderRoutes.patch('/orders/:reference', requireAdmin, async (req, res) => {
  try {
    const status = clean(req.body?.status, 20);
    if (!STATUSES.includes(status)) {
      res.status(400).json({ error: `Statut inconnu. Attendu : ${STATUSES.join(', ')}.` });
      return;
    }
    let updated = await store.orders.update(req.params.reference, {
      status,
      adminNote: clean(req.body?.adminNote, 1000),
      updatedAt: new Date().toISOString(),
    });
    if (!updated) {
      res.status(404).json({ error: 'Commande introuvable' });
      return;
    }
    // Marking a WhatsApp sale « Livrée » is what reports it to Meta.
    if (shouldReportChatSale(updated)) {
      updated = (await sendPurchase(updated, { source: 'chat', eventTime: new Date() })) || updated;
    }
    res.json({ ok: true, order: updated });
  } catch (e) {
    console.error('[order PATCH]', e);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

adminOrderRoutes.delete('/orders/:reference', requireAdmin, async (req, res) => {
  try {
    const done = await store.orders.remove(req.params.reference);
    if (!done) {
      res.status(404).json({ error: 'Commande introuvable' });
      return;
    }
    console.log('[order] %s supprimée', req.params.reference);
    res.json({ ok: true });
  } catch (e) {
    console.error('[order DELETE]', e);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});
