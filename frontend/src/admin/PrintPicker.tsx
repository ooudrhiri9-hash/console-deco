'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError } from '@/admin/client';
import { HQ_ACCEPT, uploadHq } from '@/admin/hqImages';
import type { Order } from '@/admin/types';

/**
 * « Choisir les images » : depuis une commande confirmée ou expédiée, ouvre le
 * dossier des images HQ. Une image par toile (2 pour un duo, 3 pour un trio),
 * celle du tableau commandé étant déjà proposée. Le format, le cadre et la
 * quantité viennent de la commande : rien à saisir ici.
 *
 * « Continuer » met les toiles prêtes dans le fichier ouvert (page Impression),
 * que l'on remplit commande après commande avant de créer un seul PDF.
 */

type Slot = {
  key: string;
  code: string;
  name: string;
  panel: number;
  panels: number;
  unit: number;
  qty: number;
  sizeLabel: string;
  frame: string;
  colour: string;
  state: 'attente' | 'pret' | 'ouvert' | 'fichier' | 'imprime';
  problem: string;
  size: { w: number; h: number } | null;
  imageName: string;
  image: { thumb: string } | null;
};

type HqItem = { name: string; code: string; panel: number; title: string; version: number };

/** Le bouton n'existe que pour une commande imprimable qui contient un tableau. */
export const canPrint = (o: Order) =>
  (o.status === 'confirmee' || o.status === 'expediee') && o.items.some((i) => /^(TAB|TBR|DUO|TRI)-\d{3}$/.test(i.id));

const base = (file: string) => file.replace(/\.jpe?g$/i, '');
const LOCKED: Partial<Record<Slot['state'], string>> = { fichier: 'Déjà dans un PDF', imprime: 'Déjà imprimée' };

export default function PrintPicker({ reference, small = false, onAdded, onChanged }: {
  reference: string;
  small?: boolean;
  /** Sans lui, « Continuer » ouvre la page Impression. */
  onAdded?: (count: number) => void;
  onChanged?: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className={`adm-btn${small ? ' adm-btn--sm' : ' adm-btn--primary'}`} onClick={() => setOpen(true)}>
        Choisir les images
      </button>
      {open && (
        <PickerWindow
          reference={reference}
          onClose={() => { setOpen(false); onChanged?.(); }}
          onAdded={(count) => {
            setOpen(false);
            if (onAdded) onAdded(count);
            else window.location.assign('/admin/impression/');
          }}
        />
      )}
    </>
  );
}

function PickerWindow({ reference, onClose, onAdded }: {
  reference: string;
  onClose: () => void;
  onAdded: (count: number) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [slots, setSlots] = useState<Slot[] | null>(null);
  const [items, setItems] = useState<HqItem[]>([]);
  const [active, setActive] = useState('');
  const [query, setQuery] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const loadSlots = useCallback(async () => {
    const r = await api<{ panels: Slot[] }>(`/api/admin/print?all=1&ref=${encodeURIComponent(reference)}`);
    setSlots(r.panels);
    return r.panels;
  }, [reference]);

  useEffect(() => {
    const d = dialog.current;
    if (d && !d.open) d.showModal();
    Promise.all([loadSlots(), api<{ items: HqItem[] }>('/api/admin/print/hq')])
      .then(([list, hq]) => {
        setItems(hq.items);
        setActive((list.find((s) => s.state === 'attente') || list.find((s) => !LOCKED[s.state]))?.key || '');
      })
      .catch((e) => setError(e instanceof ApiError ? e.message : 'Chargement impossible.'));
  }, [loadSlots]);

  const slot = slots?.find((s) => s.key === active);
  const ready = (slots || []).filter((s) => s.state === 'pret');
  const waiting = (slots || []).filter((s) => s.state === 'attente');

  // Les images du tableau commandé d'abord, puis toute la bibliothèque.
  const shown = useMemo(() => {
    const flat = (s: string) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const q = flat(query.trim());
    return items
      .filter((i) => !q || flat(`${i.name} ${i.title}`).includes(q))
      .sort((a, b) => Number(b.code === slot?.code) - Number(a.code === slot?.code));
  }, [items, query, slot?.code]);

  async function choose(item: HqItem) {
    if (!slot || saving) return;
    setSaving(true);
    setError('');
    try {
      const own = `${slot.code}_${slot.panel}`;
      const image = base(item.name) === own ? null : base(item.name);
      await api('/api/admin/print/panels', { method: 'PATCH', body: { key: slot.key, image } });
      const list = await loadSlots();
      // Toile suivante de la commande, s'il en reste une à remplir.
      const next = list.slice(list.findIndex((s) => s.key === slot.key) + 1).find((s) => !LOCKED[s.state]);
      if (next) setActive(next.key);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Choix impossible.');
    }
    setSaving(false);
  }

  /** L'image vient du dossier de cet ordinateur : elle devient celle du tableau, pour cette commande et les suivantes. */
  async function takeFromComputer(file: File | undefined) {
    if (!slot || !file || saving) return;
    const own = `${slot.code}_${slot.panel}`;
    if (items.some((i) => base(i.name) === own)
      && !window.confirm(`${own} a déjà une image. La remplacer par « ${file.name} » ?`)) return;
    setSaving(true);
    setError('');
    try {
      await uploadHq(file, own);
      if (slot.imageName !== own) await api('/api/admin/print/panels', { method: 'PATCH', body: { key: slot.key, image: null } });
      const [list, hq] = await Promise.all([loadSlots(), api<{ items: HqItem[] }>('/api/admin/print/hq')]);
      setItems(hq.items);
      const next = list.slice(list.findIndex((s) => s.key === slot.key) + 1).find((s) => s.state === 'attente');
      if (next) setActive(next.key);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Envoi impossible.');
    }
    setSaving(false);
  }

  async function add() {
    setSaving(true);
    setError('');
    try {
      await api('/api/admin/print/open', { method: 'POST', body: { keys: ready.map((s) => s.key) } });
      onAdded(ready.length);
      return;
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Ajout impossible.');
    }
    setSaving(false);
  }

  // La même image sur deux toiles d'un même duo / trio : presque toujours une erreur.
  const twice = (slots || []).some((a, i, all) => a.image && !LOCKED[a.state] && all.some((b, j) => j > i
    && b.imageName === a.imageName && b.panel !== a.panel
    && b.key.split(':').slice(0, 3).join() === a.key.split(':').slice(0, 3).join()));

  return (
    <dialog ref={dialog} className="adm-pick" onClose={onClose} aria-label={`Images de ${reference}`}>
      <div className="adm-pick__head">
        <h2 className="adm-h">Images à imprimer — {reference}</h2>
        <button type="button" className="adm-btn adm-btn--sm" onClick={onClose}>Fermer</button>
      </div>

      <div className="adm-pick__body">
        {error && <p className="adm-alert adm-alert--err">{error}</p>}
        {!slots ? !error && <p className="adm-muted">Chargement…</p> : (
          <>
            <p className="adm-muted">1. Cliquez sur une toile de la commande. 2. Choisissez son image. La taille vient de la commande.</p>
            <div className="adm-pick__slots">
              {slots.map((s) => (
                <button
                  key={s.key}
                  type="button"
                  className={`adm-pick__slot${s.key === active ? ' is-active' : ''}`}
                  disabled={Boolean(LOCKED[s.state])}
                  aria-pressed={s.key === active}
                  onClick={() => setActive(s.key)}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  {s.image ? <img src={s.image.thumb} alt="" /> : <span className="adm-pick__none">Image à choisir</span>}
                  <span>
                    <strong>{s.code}</strong>{s.panels > 1 && ` toile ${s.panel}/${s.panels}`}{s.qty > 1 && ` · ex. ${s.unit}/${s.qty}`}
                    <small>{s.sizeLabel || 'Taille inconnue'}</small>
                    <small>{s.frame}{s.colour ? ` ${s.colour.toLowerCase()}` : ''}</small>
                    {s.size && <small>Imprimé : {s.size.w} × {s.size.h} cm</small>}
                    <small className={s.state === 'attente' ? 'is-bad' : 'is-ok'}>{LOCKED[s.state] || s.problem || (s.state === 'ouvert' && `Dans le fichier ouvert · ${s.imageName}`) || `Image ${s.imageName}`}</small>
                  </span>
                </button>
              ))}
            </div>
            {twice && <p className="adm-alert adm-alert--info">La même image est choisie pour deux toiles du même tableau. Vérifiez avant de continuer.</p>}

            {slot && (
              <>
                <label className="adm-field">
                  <span>Image de {slot.code}{slot.panels > 1 && `, toile ${slot.panel}/${slot.panels}`}, depuis le dossier de cet ordinateur</span>
                  <input
                    type="file"
                    accept={HQ_ACCEPT}
                    disabled={saving}
                    style={{ maxWidth: '100%' }}
                    onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; takeFromComputer(f); }}
                  />
                  <small>{saving ? 'Enregistrement…' : 'Le nom du fichier n’a pas d’importance. L’image est gardée pour les prochaines commandes.'}</small>
                </label>
                <label className="adm-field">
                  <span>Ou une image déjà envoyée ({items.length})</span>
                  <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Chercher un code ou un nom : DUO-007, Harmonie…" />
                </label>
                <div className="adm-pick__grid" aria-busy={saving}>
                  {shown.map((i) => (
                    <button
                      key={i.name}
                      type="button"
                      className={`adm-pick__img${slot.image && slot.imageName === base(i.name) ? ' is-active' : ''}`}
                      onClick={() => choose(i)}
                      disabled={saving}
                    >
                      <Thumb item={i} />
                      <strong>{base(i.name)}</strong>
                      <small>{i.title}</small>
                      {i.code === slot.code && <span className="adm-badge adm-badge--on">Commandé</span>}
                    </button>
                  ))}
                  {!shown.length && <p className="adm-muted">Aucune image trouvée.</p>}
                </div>
              </>
            )}
          </>
        )}
      </div>

      <div className="adm-pick__foot">
        <span className="adm-small adm-muted">
          {slots && `${ready.length} toile(s) à ajouter${slots.some((s) => s.state === 'ouvert') ? `, ${slots.filter((s) => s.state === 'ouvert').length} déjà dans le fichier ouvert` : ''}${waiting.length ? `, ${waiting.length} sans image utilisable` : ''}`}
        </span>
        <button type="button" className="adm-btn adm-btn--primary" disabled={!ready.length || saving} onClick={add}>
          Continuer : ajouter au fichier
        </button>
      </div>
    </dialog>
  );
}

const thumbs = new Map<string, string>();

/** Vignette demandée seulement quand elle arrive à l'écran : le dossier comptera des centaines d'images. */
export function Thumb({ item }: { item: Pick<HqItem, 'name' | 'version'> }) {
  const id = `${item.name}@${item.version}`;
  const [src, setSrc] = useState(thumbs.get(id) || '');
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (src || !box.current) return undefined;
    let alive = true;
    const io = new IntersectionObserver((seen) => {
      if (!seen.some((e) => e.isIntersecting)) return;
      io.disconnect();
      api<{ thumb: string }>(`/api/admin/print/hq/${base(item.name)}/thumb`)
        .then((r) => { thumbs.set(id, r.thumb); if (alive) setSrc(r.thumb); })
        .catch(() => {});
    }, { rootMargin: '200px' });
    io.observe(box.current);
    return () => { alive = false; io.disconnect(); };
  }, [src, id, item.name]);
  return (
    <span ref={box} className="adm-pick__thumb">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {src && <img src={src} alt="" />}
    </span>
  );
}
