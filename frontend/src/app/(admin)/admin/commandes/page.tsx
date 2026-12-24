'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import AdminShell from '@/admin/AdminShell';
import { api, ApiError } from '@/admin/client';
import { dateTime, dh } from '@/admin/format';
import PrintPicker, { canPrint } from '@/admin/PrintPicker';
import { codesOf, MAX_COD, parcelsOf, splitCod } from '@/admin/parcels';
import { STATUS_LABEL, type AdminProduct, type Order, type OrderStatus } from '@/admin/types';
import { confirmLink, editUrl, linkActive, waNumber } from '@/admin/waMessages';

/**
 * Le lien personnel « Modifier ma commande » : le client corrige lui-même
 * produit, format, cadre, quantités et adresse. Actif tant que la commande est
 * « nouvelle » ou « confirmée » et sans colis Forcelog.
 */
function ClientEditLink({ order }: { order: Order }) {
  const [copied, setCopied] = useState(false);
  const url = editUrl(order);
  if (!url) return null;
  const first = String(order.customer.name || '').trim().split(/\s+/)[0] || '';
  const message = order.locale === 'en'
    ? `Hello ${first}, here is the link to change your Maison Déco order ${order.reference} (product, size, frame, quantity, address):\n${url}`
    : `Bonjour ${first}, voici le lien pour modifier votre commande Maison Déco ${order.reference} (produit, format, cadre, quantité, adresse) :\n${url}`;
  const to = waNumber(order.customer.phone);
  return (
    <div className="adm-fl">
      <h3 className="adm-legend">Lien de modification pour le client</h3>
      {linkActive(order) ? (
        <div className="adm-row">
          <input
            readOnly
            aria-label="Lien de modification"
            value={url}
            style={{ flex: '1 1 320px' }}
            onFocus={(e) => e.currentTarget.select()}
          />
          <button
            type="button"
            className="adm-btn"
            onClick={() => navigator.clipboard?.writeText(url).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 2000);
            })}
          >
            {copied ? 'Copié ✓' : 'Copier le lien'}
          </button>
          {to && (
            <a
              className="adm-btn adm-btn--wa"
              href={`https://api.whatsapp.com/send/?phone=${to}&text=${encodeURIComponent(message)}&type=phone_number&app_absent=0`}
              target="_blank"
              rel="noreferrer"
            >
              Envoyer sur WhatsApp
            </a>
          )}
        </div>
      ) : (
        <p className="adm-small adm-muted" style={{ margin: 0 }}>
          {order.forcelog?.trackingNumber
            ? 'Inactif : un colis Forcelog existe. Annulez-le (ci-dessus) pour que le client puisse modifier sa commande.'
            : 'Inactif : seule une commande « nouvelle » ou « confirmée » se modifie en ligne.'}
        </p>
      )}
    </div>
  );
}

/**
 * Ouvre WhatsApp sur la conversation du client, le message de confirmation
 * déjà écrit : il ne reste qu'à appuyer sur Envoyer.
 */
function WhatsAppConfirm({ order, compact = false }: { order: Order; compact?: boolean }) {
  const href = confirmLink(order);
  if (!href) {
    return <span className="adm-small adm-muted" title="Numéro non valide pour WhatsApp">N° invalide</span>;
  }
  return (
    <a
      className={`adm-btn${compact ? ' adm-btn--sm' : ''} adm-btn--wa`}
      href={href}
      target="_blank"
      rel="noreferrer"
      title="Ouvre WhatsApp avec le message de confirmation prêt à envoyer"
    >
      {compact ? 'WhatsApp' : 'Confirmer sur WhatsApp'}
    </a>
  );
}

/** Libellés lisibles des statuts Forcelog les plus courants. */
const FL_LABEL: Record<string, string> = {
  NEW_PARCEL: 'Colis créé',
  WAITING_PICKUP: 'En attente de ramassage',
  PICKED_UP: 'Ramassé',
  IN_PROGRESS: 'En cours de livraison',
  DISTRIBUTION: 'En distribution',
  RELAUNCH: 'Relance',
  POSTPONED: 'Reporté',
  DELIVERED: 'Livré',
  REFUSED: 'Refusé',
  RETURNED: 'Retourné',
  CANCELED: 'Annulé',
  CANCELLED: 'Annulé',
};
const flLabel = (s?: string) => (s ? FL_LABEL[s] ?? s.replace(/_/g, ' ').toLowerCase() : '');

/** Le colis Forcelog : numéro de suivi + dernier statut reçu. */
function ForcelogBadge({ order }: { order: Order }) {
  const f = order.forcelog;
  if (!f) return null;
  if (!f.trackingNumber) {
    return f.error ? <span className="adm-badge adm-badge--danger" title={f.error}>Forcelog : refusé</span> : null;
  }
  return (
    <div className="adm-small">
      {f.problem && <span className="adm-badge adm-badge--danger">Colis : {flLabel(f.parcelStatus) || 'à vérifier'}</span>}
      {parcelsOf(order).map((p) => (
        <div key={p.trackingNumber} className="adm-muted">
          Forcelog <code>{p.trackingNumber}</code>
          {p.parcelStatus && (!p.problem || f.parcels) && <> · {flLabel(p.parcelStatus)}</>}
          {p.secondaryStatus && <> ({flLabel(p.secondaryStatus)})</>}
        </div>
      ))}
      {f.group && <div className="adm-muted">Même colis : {f.group.filter((r) => r !== order.reference).join(', ')}</div>}
    </div>
  );
}

type Sibling = NonNullable<Order['sameClient']>[number];

/** Une autre commande du client peut partir dans le même colis : confirmée, avec un prix, pas encore envoyée. */
const canJoin = (s: Sibling) => s.status === 'confirmee' && !s.trackingNumber && !s.quoteOnly && s.total > 0;
const plain = (v: string) => v.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const sameCity = (a: string, b: string) => !plain(a) || !plain(b) || plain(a) === plain(b);

/**
 * Les autres commandes du même client : les cocher les met dans le même colis,
 * donc un seul frais de livraison.
 */
function SameClient({ order, picked, onPick }: { order: Order; picked: string[]; onPick: (refs: string[]) => void }) {
  const list = order.sameClient || [];
  if (!list.length) return null;
  const all = [order, ...list.filter((s) => picked.includes(s.reference))];
  const total = all.reduce((n, o) => n + o.total, 0);
  const apart = all.reduce((n, o) => n + splitCod(o.total).length, 0);
  const together = splitCod(total).length;
  return (
    <fieldset className="adm-same">
      <legend>Ce client a {list.length > 1 ? `${list.length} autres commandes` : 'une autre commande'} : mettez-les dans le même colis</legend>
      {list.map((s) => (
        <label key={s.reference} className="adm-small">
          <input
            type="checkbox"
            disabled={!canJoin(s)}
            checked={canJoin(s) && picked.includes(s.reference)}
            onChange={(e) => onPick(e.target.checked ? [...picked, s.reference] : picked.filter((r) => r !== s.reference))}
          />
          <span>
            <code>{s.reference}</code> · {dateTime(s.createdAt)} · <strong>{s.quoteOnly ? 'devis' : dh(s.total)}</strong>
            <br />
            <span className="adm-muted">{[s.address, s.city].filter(Boolean).join(', ')}</span>
            {canJoin(s) && (plain(s.address) !== plain(order.customer.address) || !sameCity(s.city, order.customer.city)) && (
              <span className="adm-badge adm-badge--warn">Adresse différente : vérifiez</span>
            )}
            {!canJoin(s) && (
              <span className="adm-badge">
                {s.trackingNumber
                  ? `Déjà dans le colis ${s.trackingNumber} : annulez ce colis pour regrouper`
                  : s.quoteOnly ? 'Prix à fixer avant de regrouper' : 'À confirmer avant de regrouper'}
              </span>
            )}
          </span>
        </label>
      ))}
      {all.length > 1 && (
        <p className="adm-small">
          <strong>{all.length} commandes, {dh(total)} à encaisser : {together} colis au lieu de {apart}.</strong>{' '}
          {together === apart && `Aucune livraison économisée (Forcelog n’encaisse pas plus de ${dh(MAX_COD)} par colis). `}
          Livraison à l’adresse de la commande {order.reference} : {[order.customer.address, order.customer.city].filter(Boolean).join(', ')}.
        </p>
      )}
    </fieldset>
  );
}

/** Ouvre le PDF base64 renvoyé par l'API dans un nouvel onglet (impression). */
function openPdf(base64: string, name: string) {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
  const w = window.open(url, '_blank');
  if (!w) {
    const a = document.createElement('a');
    a.href = url;
    a.download = `${name}.pdf`;
    a.click();
  }
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export default function OrdersPage() {
  return (
    <AdminShell title="Commandes">
      <OrdersView />
    </AdminShell>
  );
}

const STATUSES = Object.keys(STATUS_LABEL) as OrderStatus[];

/** Colour of the status pill: what still needs doing stands out, closed is quiet. */
const badgeClass = (s: OrderStatus) => {
  if (s === 'nouvelle') return 'adm-badge adm-badge--warn';
  if (s === 'annulee') return 'adm-badge adm-badge--danger';
  if (s === 'livree') return 'adm-badge adm-badge--on';
  return 'adm-badge';
};

/** Hours a "nouvelle" order may wait for a WhatsApp answer before someone calls. */
const CALL_AFTER_HOURS = 3;
const TO_CALL = 'a-rappeler';

/**
 * A new order needs a phone call when WhatsApp could not do the job: never
 * sent (quote, older order, WhatsApp off), failed, or left unanswered.
 */
const needsCall = (o: Order) => {
  if (o.status !== 'nouvelle') return false;
  const wa = o.whatsapp;
  if (!wa || wa.status === 'failed' || wa.status === 'disabled') return true;
  return Date.now() - new Date(wa.at).getTime() > CALL_AFTER_HOURS * 3_600_000;
};

const WA_LABEL: Record<string, string> = {
  sent: 'WhatsApp envoyé',
  delivered: 'WhatsApp reçu',
  read: 'WhatsApp lu',
  failed: 'WhatsApp en échec',
  disabled: 'WhatsApp non configuré',
};

function WhatsAppBadge({ order }: { order: Order }) {
  if (order.confirmation?.by === 'whatsapp') {
    return (
      <div className="adm-small adm-muted">
        {order.confirmation.result === 'annulee' ? 'Annulée' : 'Confirmée'} par le client (WhatsApp)
      </div>
    );
  }
  if (order.status !== 'nouvelle') return null;
  return (
    <>
      {order.whatsapp && (
        <div className={`adm-small ${order.whatsapp.status === 'failed' ? '' : 'adm-muted'}`}>
          {WA_LABEL[order.whatsapp.status] ?? order.whatsapp.status}
        </div>
      )}
      {needsCall(order) && <span className="adm-badge adm-badge--warn">À rappeler</span>}
    </>
  );
}

/** Where the sale stands with Meta: only shown once something was attempted or is due. */
function MetaBadge({ order }: { order: Order }) {
  const p = order.capi?.purchase;
  if (p?.status === 'sent') {
    return <div className="adm-small adm-muted">Envoyée à Meta{p.test ? ' (test)' : ''}</div>;
  }
  if (p?.status === 'failed') {
    return <span className="adm-badge adm-badge--danger" title={p.error || ''}>Meta : échec</span>;
  }
  if (order.channel === 'whatsapp' && order.status === 'livree') {
    return <div className="adm-small adm-muted">Meta non configuré</div>;
  }
  return null;
}

/** Meta accepts website events up to 7 days old (same rule as the server). */
const META_MAX_AGE_MS = 7 * 24 * 3600 * 1000 - 60_000;

/** Whether the « Envoyer la vente à Meta » button applies to this order. */
function canSendToMeta(order: Order) {
  if (order.capi?.purchase?.status === 'sent') return false;
  if (order.channel === 'whatsapp') return order.status === 'livree';
  return order.status !== 'annulee' && !order.quoteOnly && order.total > 0 &&
    Date.now() - new Date(order.createdAt).getTime() < META_MAX_AGE_MS;
}

type LeadInfo = { ref: string; channel: string; createdAt: string; fromMetaAd: boolean };

const EMPTY_SALE = {
  leadRef: '', name: '', phone: '', city: '', address: '',
  description: '', qty: '1', total: '', status: 'confirmee', adminNote: '',
};

/**
 * Une vente conclue sur WhatsApp, saisie à la main.
 *
 * Si le client est venu d'un bouton du site, son premier message porte
 * « [Réf. MD-XXXX] » : la recopier ici rattache la vente au clic, donc à la
 * pub qui l'a amené. Passée « Livrée », la vente part chez Meta comme achat.
 */
function WhatsAppSaleForm({ onCreated, onCancel }: { onCreated: (o: Order, msg: string) => void; onCancel: () => void }) {
  const [f, setF] = useState(EMPTY_SALE);
  const [lead, setLead] = useState<LeadInfo | null | 'unknown'>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof EMPTY_SALE) => (e: { target: { value: string } }) =>
    setF((v) => ({ ...v, [k]: e.target.value }));

  // La référence est vérifiée dès qu'elle est complète : Omar voit tout de
  // suite si le client vient d'une pub.
  const ref = (f.leadRef.toUpperCase().match(/MD-[A-Z0-9]{4}/) || [''])[0];
  useEffect(() => {
    if (!ref) {
      setLead(null);
      return;
    }
    let live = true;
    api<{ lead: LeadInfo }>(`/api/admin/leads/${ref}`)
      .then(({ lead: l }) => live && setLead(l))
      .catch(() => live && setLead('unknown'));
    return () => {
      live = false;
    };
  }, [ref]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const { order, lead: l, capiEnabled } = await api<{
        order: Order;
        lead: { found: boolean; fromMetaAd: boolean } | null;
        capiEnabled: boolean;
      }>('/api/admin/orders/whatsapp', {
        method: 'POST',
        body: {
          leadRef: f.leadRef,
          customer: { name: f.name, phone: f.phone, city: f.city, address: f.address },
          description: f.description,
          qty: Number(f.qty) || 1,
          total: Number(f.total.replace(/\s/g, '')) || 0,
          status: f.status,
          adminNote: f.adminNote,
        },
      });
      const parts = [`Vente ${order.reference} enregistrée.`];
      if (l?.fromMetaAd) parts.push('Client venu d’une pub Meta.');
      else if (l?.found) parts.push('Référence trouvée (client venu du site, sans pub).');
      else if (l) parts.push('Référence inconnue : la vente sera reliée par le numéro de téléphone seulement.');
      if (order.status === 'livree') {
        parts.push(order.capi?.purchase?.status === 'sent'
          ? 'Envoyée à Meta.'
          : capiEnabled ? 'Envoi à Meta échoué, réessayez depuis le détail.' : 'Meta non configuré sur le serveur.');
      } else {
        parts.push('Elle partira chez Meta quand vous la passerez « Livrée ».');
      }
      onCreated(order, parts.join(' '));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Enregistrement impossible.');
    }
    setBusy(false);
  }

  return (
    <form className="adm-card adm-stack" onSubmit={submit}>
      <h2 className="adm-legend">Nouvelle vente WhatsApp</h2>
      {error && <p className="adm-alert adm-alert--err">{error}</p>}
      <div className="adm-row">
        <label className="adm-field" style={{ flex: '0 1 220px' }}>
          <span>Réf. dans le message (facultatif)</span>
          <input value={f.leadRef} onChange={set('leadRef')} placeholder="MD-7K2M" />
        </label>
        <div className="adm-small" style={{ alignSelf: 'end', paddingBottom: '.6rem' }}>
          {lead === 'unknown' && <span className="adm-badge adm-badge--warn">Référence inconnue</span>}
          {lead && lead !== 'unknown' && (
            lead.fromMetaAd
              ? <span className="adm-badge adm-badge--on">Venu d’une pub Meta</span>
              : <span className="adm-badge">Venu du site (sans pub)</span>
          )}
        </div>
      </div>
      <div className="adm-row">
        <label className="adm-field" style={{ flex: '1 1 200px' }}>
          <span>Nom *</span>
          <input required value={f.name} onChange={set('name')} />
        </label>
        <label className="adm-field" style={{ flex: '1 1 160px' }}>
          <span>Téléphone *</span>
          <input required type="tel" value={f.phone} onChange={set('phone')} placeholder="06 00 00 00 00" />
        </label>
        <label className="adm-field" style={{ flex: '1 1 140px' }}>
          <span>Ville</span>
          <input value={f.city} onChange={set('city')} />
        </label>
        <label className="adm-field" style={{ flex: '2 1 240px' }}>
          <span>Adresse</span>
          <input value={f.address} onChange={set('address')} />
        </label>
      </div>
      <div className="adm-row">
        <label className="adm-field" style={{ flex: '3 1 280px' }}>
          <span>Ce qui a été commandé *</span>
          <input required value={f.description} onChange={set('description')} placeholder="Tableau Totem 50×75, cadre doré" />
        </label>
        <label className="adm-field" style={{ flex: '0 1 90px' }}>
          <span>Quantité</span>
          <input type="number" min={1} max={99} value={f.qty} onChange={set('qty')} />
        </label>
        <label className="adm-field" style={{ flex: '0 1 140px' }}>
          <span>Montant total (DH) *</span>
          <input required inputMode="numeric" value={f.total} onChange={set('total')} placeholder="230" />
        </label>
        <label className="adm-field" style={{ flex: '0 1 180px' }}>
          <span>Statut</span>
          <select value={f.status} onChange={set('status')}>
            <option value="confirmee">Confirmée</option>
            <option value="livree">Déjà livrée (envoyer à Meta)</option>
          </select>
        </label>
      </div>
      <label className="adm-field">
        <span>Note interne</span>
        <input value={f.adminNote} onChange={set('adminNote')} />
      </label>
      <div className="adm-row">
        <button type="submit" className="adm-btn adm-btn--primary" disabled={busy}>
          {busy ? 'Enregistrement…' : 'Enregistrer la vente'}
        </button>
        <button type="button" className="adm-btn" onClick={onCancel}>Annuler</button>
      </div>
    </form>
  );
}

function OrdersView() {
  const [orders, setOrders] = useState<Order[]>([]);
  const [status, setStatus] = useState('');
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<string>('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      const params = new URLSearchParams();
      if (status) params.set('status', status === TO_CALL ? 'nouvelle' : status);
      if (query.trim()) params.set('q', query.trim());
      const { orders: list } = await api<{ orders: Order[] }>(
        `/api/admin/orders${params.toString() ? `?${params}` : ''}`,
      );
      setOrders(status === TO_CALL ? list.filter(needsCall) : list);
      setError('');
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Chargement impossible.');
    }
    setLoading(false);
  }, [status, query]);

  useEffect(() => {
    load();
  }, [load]);

  // La commande ne garde pas la photo : on la relit dans le catalogue, par
  // référence. Une pièce supprimée depuis s'affiche simplement sans image.
  const [images, setImages] = useState<Record<string, string>>({});
  useEffect(() => {
    api<{ products: AdminProduct[] }>('/api/admin/products')
      .then(({ products }) => setImages(
        Object.fromEntries(products.filter((p) => p.images?.[0]).map((p) => [p.id, p.images[0]])),
      ))
      .catch(() => {}); // sans photos, la page reste utilisable
  }, []);

  // La clé du lien client n'est donnée que par la liste : on la garde.
  const replace = (saved: Order) => {
    setOrders((list) => list.map((o) => (o.reference === saved.reference ? { ...saved, editKey: saved.editKey ?? o.editKey } : o)));
    // Les autres commandes de ce client changent avec elle (regroupement, statuts).
    const before = orders.find((o) => o.reference === saved.reference);
    if (before?.sameClient || before?.forcelog?.group || saved.forcelog?.group || before?.forcelog?.trackingNumber !== saved.forcelog?.trackingNumber) load(true);
  };

  async function setOrderStatus(order: Order, next: OrderStatus, adminNote?: string) {
    try {
      const { order: saved } = await api<{ order: Order }>(`/api/admin/orders/${order.reference}`, {
        method: 'PATCH',
        body: { status: next, adminNote: adminNote ?? order.adminNote ?? '' },
      });
      replace(saved);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Modification impossible.');
    }
  }

  async function resendWhatsApp(order: Order) {
    try {
      const { order: saved } = await api<{ order: Order }>(
        `/api/admin/orders/${order.reference}/whatsapp`,
        { method: 'POST' },
      );
      replace(saved);
      setError('');
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Envoi WhatsApp impossible.');
    }
  }

  async function resendMeta(order: Order) {
    try {
      const { order: saved } = await api<{ order: Order }>(
        `/api/admin/orders/${order.reference}/meta`,
        { method: 'POST' },
      );
      replace(saved);
      setError(saved.capi?.purchase?.status === 'sent' ? '' : `Envoi à Meta échoué : ${saved.capi?.purchase?.error || 'raison inconnue'}`);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Envoi à Meta impossible.');
    }
  }

  async function sendToForcelog(order: Order, city: string, others: string[]) {
    const total = (order.sameClient || []).reduce((n, s) => (others.includes(s.reference) ? n + s.total : n), order.total);
    const parts = splitCod(total);
    if (parts.length > 1 && !window.confirm(
      `Forcelog n’encaisse pas plus de ${dh(MAX_COD)} par colis.\n\n` +
      `${others.length ? `Les ${others.length + 1} commandes partent` : 'La commande part'} en ${parts.length} tickets pour le même client : ${parts.map((p) => dh(p)).join(' + ')} = ${dh(total)}.\n\n` +
      'Créer ces tickets ?',
    )) return;
    try {
      const { order: saved } = await api<{ order: Order }>(
        `/api/admin/orders/${order.reference}/forcelog`,
        { method: 'POST', body: { city, ...(others.length ? { with: others } : {}) } },
      );
      replace(saved);
      setError('');
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Envoi à Forcelog impossible.');
      load();
    }
  }

  async function forcelogLabel(order: Order, code: string) {
    try {
      const { pdf, trackingNumber } = await api<{ pdf: string; trackingNumber: string }>(
        `/api/admin/orders/${order.reference}/forcelog/label?code=${encodeURIComponent(code)}`,
      );
      openPdf(pdf, `etiquette-${trackingNumber}`);
      setError('');
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Étiquette indisponible.');
    }
  }

  async function cancelForcelog(order: Order) {
    const n = parcelsOf(order).length;
    const group = order.forcelog?.group;
    if (!window.confirm(
      (n > 1
        ? `Annuler les ${n} tickets Forcelog (${codesOf(order)}) ?\n\nIls seront supprimés chez Forcelog (seulement si aucun n’a encore été ramassé). `
        : `Annuler le colis Forcelog ${codesOf(order)} ?\n\nIl sera supprimé chez Forcelog (seulement s’il n’a pas encore été ramassé). `) +
      (group ? `Les ${group.length} commandes de ce colis (${group.join(', ')}) repassent « confirmées »` : 'La commande repasse « confirmée »') +
      ' : vous pourrez la corriger puis la renvoyer (nouveau numéro de suivi, nouvelle étiquette).',
    )) return;
    try {
      const { order: saved } = await api<{ order: Order }>(`/api/admin/orders/${order.reference}/forcelog/cancel`, { method: 'POST' });
      replace(saved);
      setError('');
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Annulation du colis impossible.');
      load();
    }
  }

  const [showSale, setShowSale] = useState(false);
  const [notice, setNotice] = useState('');

  async function removeOrder(order: Order) {
    if (!window.confirm(`Supprimer la commande ${order.reference} ? Cette action est définitive.`)) return;
    try {
      await api(`/api/admin/orders/${order.reference}`, { method: 'DELETE' });
      setOrders((list) => list.filter((o) => o.reference !== order.reference));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Suppression impossible.');
    }
  }

  return (
    <div className="adm-stack">
      {error && <p className="adm-alert adm-alert--err">{error}</p>}
      {notice && <p className="adm-alert adm-alert--ok">{notice}</p>}

      {showSale && (
        <WhatsAppSaleForm
          onCancel={() => setShowSale(false)}
          onCreated={(order, msg) => {
            setOrders((list) => [order, ...list]);
            setNotice(msg);
            setShowSale(false);
          }}
        />
      )}

      <div className="adm-card">
        <div className="adm-row">
          <label className="adm-field" style={{ flex: '1 1 240px' }}>
            <span>Rechercher</span>
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Référence, nom, téléphone, ville"
            />
          </label>
          <label className="adm-field" style={{ flex: '0 1 220px' }}>
            <span>Statut</span>
            <select value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">Tous</option>
              <option value={TO_CALL}>À rappeler (sans réponse WhatsApp)</option>
              {STATUSES.map((s) => (
                <option key={s} value={s}>{STATUS_LABEL[s]}</option>
              ))}
            </select>
          </label>
          {!showSale && (
            <button
              type="button"
              className="adm-btn adm-btn--primary"
              style={{ marginLeft: 'auto' }}
              onClick={() => {
                setNotice('');
                setShowSale(true);
              }}
            >
              + Vente WhatsApp
            </button>
          )}
          <button type="button" className="adm-btn" style={showSale ? { marginLeft: 'auto' } : undefined} onClick={() => load()}>
            Actualiser
          </button>
        </div>
      </div>

      {loading ? (
        <p className="adm-muted">Chargement…</p>
      ) : (
        <div className="adm-card">
          <div className="adm-tablewrap">
            <table className="adm-table">
              <thead>
                <tr>
                  <th>Référence</th>
                  <th>Date</th>
                  <th>Client</th>
                  <th>Ville</th>
                  <th className="adm-num">Articles</th>
                  <th className="adm-num">Total</th>
                  <th>Statut</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {orders.map((o) => (
                  <Row
                    key={o.reference}
                    order={o}
                    open={open === o.reference}
                    onToggle={() => setOpen(open === o.reference ? '' : o.reference)}
                    onStatus={setOrderStatus}
                    onResend={resendWhatsApp}
                    onMeta={resendMeta}
                    onRemove={removeOrder}
                    onForcelog={sendToForcelog}
                    onLabel={forcelogLabel}
                    onCancelForcelog={cancelForcelog}
                    images={images}
                  />
                ))}
                {!orders.length && (
                  <tr><td colSpan={8} className="adm-muted">Aucune commande.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

function Row({
  order,
  open,
  onToggle,
  onStatus,
  onResend,
  onMeta,
  onRemove,
  onForcelog,
  onLabel,
  onCancelForcelog,
  images,
}: {
  order: Order;
  open: boolean;
  onToggle: () => void;
  onStatus: (o: Order, s: OrderStatus, note?: string) => void;
  onResend: (o: Order) => void;
  onMeta: (o: Order) => void;
  onRemove: (o: Order) => void;
  onForcelog: (o: Order, city: string, others: string[]) => Promise<void>;
  onLabel: (o: Order, code: string) => void;
  onCancelForcelog: (o: Order) => void;
  images: Record<string, string>;
}) {
  const parcels = parcelsOf(order);
  // Cochées d'avance : même client, même ville, prêtes à partir.
  const joinable = (order.sameClient || []).filter(canJoin);
  const [choice, setChoice] = useState<string[] | null>(null);
  const others = joinable
    .filter((s) => (choice ? choice.includes(s.reference) : sameCity(s.city, order.customer.city)))
    .map((s) => s.reference);
  const sendTotal = joinable.reduce((n, s) => (others.includes(s.reference) ? n + s.total : n), order.total);
  const codParts = splitCod(sendTotal);
  const [note, setNote] = useState(order.adminNote || '');
  const [flCity, setFlCity] = useState(order.forcelog?.city || order.customer.city);
  const [sending, setSending] = useState(false);
  const canSendForcelog = order.status === 'confirmee' && !order.forcelog?.trackingNumber && !order.quoteOnly;
  const [flCities, setFlCities] = useState<string[]>([]);

  // Forcelog's own city names (Casablanca is split by quartier): loaded when
  // the detail opens, and the box pre-filled with the best match.
  useEffect(() => {
    if (!open || !canSendForcelog || flCities.length) return;
    api<{ cities: string[]; suggestion: string | null }>(`/api/admin/orders/${order.reference}/forcelog/cities`)
      .then(({ cities, suggestion }) => {
        setFlCities(cities);
        if (suggestion && !order.forcelog?.city) setFlCity(suggestion);
      })
      .catch(() => {}); // la saisie libre reste possible
  }, [open, canSendForcelog, flCities.length, order.reference, order.forcelog?.city]);
  const cityKnown = !flCities.length || flCities.some((c) => c.toLowerCase() === flCity.trim().toLowerCase());

  return (
    <>
      <tr>
        <td>
          <code>{order.reference}</code>
          {order.channel === 'whatsapp' && (
            <div className="adm-small">
              <span className="adm-badge">WhatsApp</span>
              {order.leadRef && <span className="adm-muted"> {order.leadRef}</span>}
            </div>
          )}
          {order.quoteOnly && <div className="adm-small adm-muted">Devis (prix sur demande)</div>}
        </td>
        <td className="adm-small">{dateTime(order.createdAt)}</td>
        <td>
          {order.customer.name}
          <div className="adm-small adm-muted">
            <a href={`tel:${order.customer.phone}`}>{order.customer.phone}</a>
          </div>
        </td>
        <td className="adm-small">{order.customer.city}</td>
        <td className="adm-num">{order.items.reduce((n, i) => n + i.qty, 0)}</td>
        <td className="adm-num">{dh(order.total)}</td>
        <td>
          <span className={badgeClass(order.status)}>{STATUS_LABEL[order.status]}</span>
          <WhatsAppBadge order={order} />
          <MetaBadge order={order} />
          <ForcelogBadge order={order} />
          {order.clientEditedAt && (
            <span className="adm-badge adm-badge--warn" title={`Le ${dateTime(order.clientEditedAt)}`}>
              Modifiée par le client
            </span>
          )}
          {order.sameClient && (
            <span className="adm-badge adm-badge--warn" title={order.sameClient.map((s) => s.reference).join(', ')}>
              Même client : {order.sameClient.length + 1} commandes
            </span>
          )}
        </td>
        <td className="adm-num">
          <span className="adm-quick adm-quick--end">
            {order.status === 'nouvelle' && <WhatsAppConfirm order={order} compact />}
            {canPrint(order) && <PrintPicker reference={order.reference} small />}
            <button type="button" className="adm-btn adm-btn--sm" onClick={onToggle}>
              {open ? 'Fermer' : 'Détail'}
            </button>
          </span>
        </td>
      </tr>

      {open && (
        <tr>
          <td colSpan={8} style={{ background: 'var(--surface-alt)' }}>
            <div className="adm-grid adm-grid--2">
              <div>
                <h3 className="adm-legend">Livraison</h3>
                <p className="adm-small">
                  {order.customer.address}<br />
                  {order.customer.city}<br />
                  {order.customer.email && <>{order.customer.email}<br /></>}
                  <a href={`https://wa.me/${order.customer.phone.replace(/\D/g, '').replace(/^0/, '212')}`} target="_blank" rel="noreferrer">
                    Écrire sur WhatsApp
                  </a>
                </p>
                {order.status === 'nouvelle' && (
                  <p>
                    <WhatsAppConfirm order={order} />
                  </p>
                )}
                {order.customer.notes && (
                  <p className="adm-small" style={{ marginTop: '.6rem' }}>
                    <strong>Note du client :</strong> {order.customer.notes}
                  </p>
                )}
                {order.rejected?.length > 0 && (
                  <p className="adm-alert adm-alert--err adm-small" style={{ marginTop: '.6rem' }}>
                    Articles retirés au moment de la commande (retirés du catalogue) :{' '}
                    {order.rejected.join(', ')}
                  </p>
                )}
              </div>

              <div>
                <h3 className="adm-legend">Articles</h3>
                <table className="adm-table">
                  <tbody>
                    {/* Index in the key: the same piece can appear twice with two different frames. */}
                    {order.items.map((i, k) => (
                      <tr key={`${i.id}-${k}`}>
                        <td style={{ width: '4.5rem' }}>
                          {images[i.id] && <img className="adm-thumb" src={images[i.id]} alt="" loading="lazy" />}
                        </td>
                        <td>
                          {i.name.fr}
                          <div className="adm-small adm-muted">{i.id}</div>
                          {i.options?.map((o, _, all) => (
                            <div key={o.id} className="adm-small">
                              {o.name.fr} : <strong>{o.label.fr}</strong>
                              {o.requested && (
                                <span className="adm-badge adm-badge--warn">
                                  demandé : {o.requested}
                                </span>
                              )}
                              {/* Avant le 03/12/2026, la fiche enregistrait une couleur de
                                  cadre même sur un faux cadre (qui n'a pas de moulure).
                                  Un client qui a choisi une couleur voulait sans doute la
                                  caisse américaine : on garde la couleur et on le signale. */}
                              {o.id === 'cadre' &&
                                all.some((x) => x.id === 'encadrement' && x.valueId === 'faux-cadre') && (
                                  <span className="adm-badge adm-badge--warn">
                                    faux cadre + couleur : vérifier avec le client
                                  </span>
                                )}
                            </div>
                          ))}
                          {i.quotedPrice !== undefined && (
                            <div className="adm-small adm-badge adm-badge--warn">
                              Prix affiché au client : {dh(i.quotedPrice)}
                            </div>
                          )}
                        </td>
                        <td className="adm-num">× {i.qty}</td>
                        <td className="adm-num">{dh(i.lineTotal)}</td>
                      </tr>
                    ))}
                    <tr>
                      <td colSpan={3}>Livraison</td>
                      <td className="adm-num">{order.shipping ? dh(order.shipping) : 'Offerte'}</td>
                    </tr>
                    <tr>
                      <td colSpan={3}><strong>Total</strong></td>
                      <td className="adm-num"><strong>{dh(order.total)}</strong></td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>

            <div className="adm-fl">
              <h3 className="adm-legend">Livraison Forcelog</h3>
              {order.forcelog?.trackingNumber ? (
                <div className="adm-row">
                  <p className="adm-small" style={{ margin: 0 }}>
                    {parcels.length > 1
                      ? <>{parcels.length} tickets, {dh(order.forcelog.cod ?? order.total)} en tout</>
                      : <>Colis <code>{parcels[0]?.trackingNumber}</code></>}
                    {order.forcelog.cityName && <> · {order.forcelog.cityName}</>}
                    {order.forcelog.sentAt && <> · envoyé le {dateTime(order.forcelog.sentAt)}</>}
                    {order.forcelog.pickupRequestedAt && <> · ramassage demandé le {dateTime(order.forcelog.pickupRequestedAt)}</>}
                    {order.forcelog.group && (
                      <>
                        <br />
                        <strong>{order.forcelog.group.length} commandes dans ce colis</strong> ({order.forcelog.group.join(', ')}), {dh(order.forcelog.cod ?? order.total)} à encaisser
                      </>
                    )}
                    {parcels.map((p, k) => (parcels.length > 1 || p.parcelStatus) && (
                      <span key={p.trackingNumber}>
                        <br />
                        {parcels.length > 1 && <>Ticket {k + 1} — {dh(p.cod)} : <code>{p.trackingNumber}</code></>}
                        {p.parcelStatus && <>{parcels.length > 1 ? ' · ' : 'Dernier statut : '}<strong>{flLabel(p.parcelStatus)}</strong>
                          {p.secondaryStatus && <> ({flLabel(p.secondaryStatus)})</>}
                          {p.statusAt && <> — {dateTime(p.statusAt)}</>}</>}
                      </span>
                    ))}
                  </p>
                  {parcels.map((p, k) => (
                    <button key={p.trackingNumber} type="button" className="adm-btn" onClick={() => onLabel(order, p.trackingNumber)}>
                      {parcels.length > 1 ? `Étiquette ${k + 1} (${dh(p.cod)})` : 'Télécharger l’étiquette'}
                    </button>
                  ))}
                  <button
                    type="button"
                    className="adm-btn adm-btn--danger"
                    onClick={() => onCancelForcelog(order)}
                    title="Supprime le colis chez Forcelog (s’il n’est pas encore ramassé) pour corriger la commande"
                  >
                    {parcels.length > 1 ? 'Annuler les tickets Forcelog' : 'Annuler le colis Forcelog'}
                  </button>
                </div>
              ) : canSendForcelog ? (
                <>
                <SameClient order={order} picked={others} onPick={setChoice} />
                <div className="adm-row">
                  <label className="adm-field" style={{ flex: '0 1 300px' }}>
                    <span>Ville / quartier Forcelog</span>
                    <input
                      value={flCity}
                      onChange={(e) => setFlCity(e.target.value)}
                      list={`fl-cities-${order.reference}`}
                      placeholder="Tapez pour chercher…"
                    />
                    <datalist id={`fl-cities-${order.reference}`}>
                      {flCities.map((c) => <option key={c} value={c} />)}
                    </datalist>
                    {!cityKnown && (
                      <small className="adm-small" style={{ color: 'var(--danger, #b42318)' }}>
                        Ville inconnue chez Forcelog : choisissez-la dans la liste
                        (Casablanca est découpée par quartier, sinon « Autre Quartier - Casablanca »).
                      </small>
                    )}
                  </label>
                  <button
                    type="button"
                    className="adm-btn adm-btn--primary"
                    style={{ alignSelf: 'end' }}
                    disabled={sending || !flCity.trim() || !cityKnown}
                    onClick={async () => {
                      setSending(true);
                      await onForcelog(order, flCity.trim(), others);
                      setSending(false);
                    }}
                  >
                    {sending ? 'Envoi…' : codParts.length > 1
                      ? `Envoyer ${others.length ? `les ${others.length + 1} commandes ` : ''}à Forcelog (${codParts.length} tickets : ${codParts.map((p) => dh(p)).join(' + ')})`
                      : others.length
                        ? `Envoyer les ${others.length + 1} commandes en un seul colis (${dh(sendTotal)} à encaisser)`
                        : `Envoyer à Forcelog (${dh(order.total)} à encaisser)`}
                  </button>
                </div>
                </>
              ) : (
                <p className="adm-small adm-muted" style={{ margin: 0 }}>
                  {order.status === 'nouvelle'
                    ? 'Confirmez d’abord la commande : le bouton « Envoyer à Forcelog » apparaîtra.'
                    : 'Envoi à Forcelog réservé aux commandes « confirmées ».'}
                </p>
              )}
              {order.forcelog?.error && (!order.forcelog.trackingNumber || order.forcelog.incomplete) && (
                <p className="adm-alert adm-alert--err adm-small" style={{ marginTop: '.5rem' }}>
                  Dernier refus de Forcelog : {order.forcelog.error}
                </p>
              )}
            </div>

            <ClientEditLink order={order} />

            {order.forcelogCancelled?.map((c) => (
              <p key={c.trackingNumber} className="adm-small adm-muted" style={{ margin: '.4rem 0 0' }}>
                Colis {c.parcels?.map((p) => p.trackingNumber).join(' + ') || c.trackingNumber} annulé le {dateTime(c.cancelledAt)}.
              </p>
            ))}

            <div className="adm-row" style={{ marginTop: '1rem' }}>
              <label className="adm-field" style={{ flex: '1 1 320px' }}>
                <span>Note interne</span>
                <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Rappeler lundi, acompte reçu…" />
              </label>
              <label className="adm-field" style={{ flex: '0 1 200px' }}>
                <span>Statut</span>
                <select
                  value={order.status}
                  onChange={(e) => onStatus(order, e.target.value as OrderStatus, note)}
                >
                  {STATUSES.map((s) => (
                    <option key={s} value={s}>{STATUS_LABEL[s]}</option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                className="adm-btn adm-btn--primary"
                style={{ alignSelf: 'end' }}
                onClick={() => onStatus(order, order.status, note)}
              >
                Enregistrer la note
              </button>
              {order.status === 'nouvelle' && order.whatsapp?.status !== 'disabled' && (
                <button
                  type="button"
                  className="adm-btn"
                  style={{ alignSelf: 'end' }}
                  onClick={() => onResend(order)}
                  title={order.whatsapp?.error || ''}
                >
                  {order.whatsapp ? 'Renvoyer la confirmation WhatsApp' : 'Envoyer la confirmation WhatsApp'}
                </button>
              )}
              {canSendToMeta(order) && (
                <button
                  type="button"
                  className="adm-btn"
                  style={{ alignSelf: 'end' }}
                  onClick={() => onMeta(order)}
                  title={order.capi?.purchase?.error || ''}
                >
                  Envoyer la vente à Meta
                </button>
              )}
              <button
                type="button"
                className="adm-btn adm-btn--danger"
                style={{ alignSelf: 'end', marginLeft: 'auto' }}
                onClick={() => onRemove(order)}
              >
                Supprimer
              </button>
            </div>
          </td>
        </tr>
      )}
    </>
  );
}
