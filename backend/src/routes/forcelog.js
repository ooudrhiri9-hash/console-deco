/**
 * Forcelog webhook: POST /api/webhooks/forcelog
 *
 * Forcelog sends parcel.created / parcel.updated / parcel.history with
 * { event, timestamp, data: { parcel_code, status, secondary_status,
 * is_exchange, is_essayage } }, signed with X-Forcelog-Signature.
 *
 * The order is found by its tracking number. DELIVERED marks it « livrée »
 * (once every ticket is, when the order went out as several); orders sharing
 * one parcel move together;
 * a refused / returned / cancelled parcel is flagged for the shop owner,
 * never cancelled automatically (a relaunch can still succeed).
 * Any valid call is answered 200 so Forcelog does not retry it.
 */
import { Router } from 'express';
import { store } from '../store/index.js';
import { clean } from '../lib/text.js';
import {
  forcelogCities, forcelogEnabled, forcelogWebhookEnabled, parcelStatus,
  validForcelogSignature,
} from '../lib/forcelog.js';
import { groupOf, hasParcel, withOrderLocks, withStatus } from '../lib/parcels.js';

export const forcelogRoutes = Router();

/**
 * Public: Forcelog's city names (« Casablanca - Maarif »…), for the checkout's
 * city box — an order then carries a city the courier knows, no retyping in
 * the admin. Empty list when Forcelog is off or down: the box stays free text.
 */
forcelogRoutes.get('/cities', async (_req, res) => {
  let cities = [];
  if (forcelogEnabled()) {
    cities = await forcelogCities().then((l) => l.map((c) => c.name)).catch(() => []);
  }
  res.set('Cache-Control', cities.length ? 'public, max-age=43200' : 'no-store');
  res.json({ cities });
});

const MAX_HISTORY = 40;

forcelogRoutes.post('/webhooks/forcelog', async (req, res) => {
  // With a secret: the signature proves the message comes from Forcelog.
  // Without one (Forcelog's « générer un secret » button gave none): the
  // message is only a hint and the status is read back from Forcelog's API
  // with our key, so a forged call cannot change an order.
  const signed = forcelogWebhookEnabled();
  if (signed && !validForcelogSignature(req.rawBody, req.get('x-forcelog-signature'))) {
    console.warn('[forcelog] signature invalide');
    return void res.status(401).json({ error: 'Signature invalide' });
  }
  if (!signed && !forcelogEnabled()) return void res.status(503).json({ error: 'Forcelog non configuré' });

  try {
    const event = clean(req.body?.event, 40);
    const d = req.body?.data || {};
    const code = clean(d.parcel_code, 40);
    let status = clean(d.status, 40);
    let secondary = clean(d.secondary_status, 60);
    if (!code) return void res.json({ ok: true, ignored: 'no parcel_code' });

    const order = await store.orders.find((o) => hasParcel(o, code));
    if (!order) {
      console.warn('[forcelog] colis inconnu %s (%s)', code, event);
      return void res.json({ ok: true, ignored: 'unknown parcel' });
    }

    if (!signed) {
      const real = await parcelStatus(code);
      if (!real?.status) {
        console.warn('[forcelog] %s introuvable chez Forcelog, message ignoré', code);
        return void res.json({ ok: true, ignored: 'not confirmed by Forcelog' });
      }
      status = clean(real.status, 40);
      // The payload's sub-status is kept only when Forcelog agrees on the main status.
      secondary = clean(real.secondary || (real.status === d.status ? secondary : ''), 60);
    }

    const references = groupOf(order);
    await withOrderLocks(references, async () => {
      const now = new Date().toISOString();
      const at = clean(req.body?.timestamp, 40) || now;
      for (const reference of references) {
        // Read again: the order's other ticket may have been updated meanwhile.
        const fresh = await store.orders.get(reference);
        if (!fresh || !hasParcel(fresh, code)) continue;
        const { forcelog, delivered } = withStatus(fresh, code, { status, secondary, at });
        const entry = { event, status, secondary, at, ...(forcelog.parcels ? { code } : {}) };
        forcelog.history = [...(fresh.forcelog.history || []), entry].slice(-MAX_HISTORY);
        const patch = { forcelog, updatedAt: now };
        if (delivered && fresh.status !== 'annulee' && fresh.status !== 'livree') patch.status = 'livree';
        await store.orders.update(fresh.reference, patch);
      }
    });
    console.log('[forcelog] %s %s → %s %s', references.join(' + '), code, status, secondary);
    res.json({ ok: true });
  } catch (e) {
    console.error('[forcelog webhook]', e);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});
