'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from '@/components/Link';
import { api, ApiError } from '@/admin/client';
import type { Order } from '@/admin/types';

/**
 * « Demander un ramassage » Forcelog.
 *
 * A parcel sent from /admin stays « Nouveau colis » at Forcelog until a pickup
 * is requested; then it turns « En attente de ramassage » and a courier comes
 * to the pickup address saved in Réglages. One request covers every parcel
 * waiting, and the server refuses a request when none waits (no second visit
 * booked by a double click).
 */

type Status = {
  enabled: boolean;
  configured: boolean;
  pickup: { city: string; address: string };
  waiting: { reference: string; trackingNumber: string; city: string }[];
};

export default function PickupPanel({ refresh, onDone }: { refresh: unknown; onDone: (orders: Order[], msg: string) => void }) {
  const [status, setStatus] = useState<Status | null>(null);
  const [asking, setAsking] = useState(false);
  const [comment, setComment] = useState('');
  const [stickers, setStickers] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(() => {
    api<Status>('/api/admin/forcelog/pickup').then(setStatus).catch(() => setStatus(null));
  }, []);
  useEffect(load, [load, refresh]);

  if (!status?.enabled || !status.waiting.length) return null;
  const n = status.waiting.length;

  async function request() {
    setBusy(true);
    setError('');
    try {
      const r = await api<{ count: number; orders: Order[] }>('/api/admin/forcelog/pickup', {
        method: 'POST',
        body: { comment, stickers },
      });
      setAsking(false);
      setComment('');
      onDone(r.orders, `Ramassage demandé à Forcelog pour ${r.count} colis.`);
      load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Demande de ramassage impossible.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="adm-card adm-fl">
      <h2 className="adm-legend">Ramassage Forcelog</h2>
      <p className="adm-small" style={{ margin: '0 0 .6rem' }}>
        <strong>{n} colis</strong> « Nouveau colis » attendent une demande de ramassage :{' '}
        {status.waiting.map((w) => w.reference).join(', ')}.
      </p>
      {!status.configured ? (
        <p className="adm-small adm-muted" style={{ margin: 0 }}>
          Renseignez d’abord l’adresse de ramassage dans <Link href="/admin/reglages/">Réglages</Link>.
        </p>
      ) : !asking ? (
        <button type="button" className="adm-btn adm-btn--primary" onClick={() => setAsking(true)}>
          Demander un ramassage ({n} colis)
        </button>
      ) : (
        <>
          <p className="adm-small" style={{ margin: '0 0 .6rem' }}>
            Un livreur Forcelog passera chercher les colis à : <strong>{status.pickup.address}, {status.pickup.city}</strong>.
          </p>
          <div className="adm-row">
            <label className="adm-field" style={{ flex: '1 1 280px' }}>
              <span>Note pour le livreur (facultatif)</span>
              <input value={comment} maxLength={100} onChange={(e) => setComment(e.target.value)} placeholder="Ex. : après 14 h, demander Omar" />
            </label>
            <label className="adm-small" style={{ display: 'flex', gap: '.4rem', alignItems: 'center', alignSelf: 'end' }}>
              <input type="checkbox" checked={stickers} onChange={(e) => setStickers(e.target.checked)} />
              Étiquettes déjà collées sur les colis
            </label>
          </div>
          <div className="adm-row" style={{ marginTop: '.4rem' }}>
            <button type="button" className="adm-btn adm-btn--primary" disabled={busy} onClick={request}>
              {busy ? 'Envoi…' : `Confirmer le ramassage (${n} colis)`}
            </button>
            <button type="button" className="adm-btn" disabled={busy} onClick={() => setAsking(false)}>
              Annuler
            </button>
          </div>
        </>
      )}
      {error && <p className="adm-alert adm-alert--err adm-small" style={{ marginTop: '.5rem' }}>{error}</p>}
    </div>
  );
}
