'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import AdminShell from '@/admin/AdminShell';
import { Thumb } from '@/admin/PrintPicker';
import { api, ApiError } from '@/admin/client';
import { HQ_ACCEPT, hqNameOf, uploadHq } from '@/admin/hqImages';
import type { AdminProduct } from '@/admin/types';

/**
 * Images HQ : on voit la photo de chaque tableau, on lui donne son image en
 * haute qualité depuis cet ordinateur. Le nom du fichier n'a pas d'importance.
 * Les toiles attendues par des commandes viennent en premier ; dès l'envoi,
 * elles sont « prêtes » sur la page Impression.
 */

type HqItem = { name: string; code: string; panel: number; width: number; height: number; bytes: number; version: number };
type Waiting = { reference: string; imageName: string; state: string; problem: string; sizeLabel: string };
type Slot = {
  name: string; // « DUO-007_2 »
  code: string;
  panel: number;
  panels: number;
  title: string;
  photo: string;
  hq: HqItem | null;
  /** Commandes qui attendent cette image, avec leur format. */
  orders: string[];
  problem: string;
};
type Progress = { text: string; bad?: boolean; busy?: boolean };

const PANELS: Record<string, number> = { TAB: 1, TBR: 1, DUO: 2, TRI: 3 };
const SIDE: Record<number, string[]> = { 2: ['gauche', 'droite'], 3: ['gauche', 'milieu', 'droite'] };
const IS_IMAGE = /\.(jpe?g|png|webp|tiff?)$/i;
const flat = (s: string) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const base = (file: string) => file.replace(/\.jpe?g$/i, '');
const PAGE = 60;

export default function ImagesHqPage() {
  return (
    <AdminShell title="Images HQ">
      <ImagesHqView />
    </AdminShell>
  );
}

function ImagesHqView() {
  const [products, setProducts] = useState<AdminProduct[] | null>(null);
  const [items, setItems] = useState<HqItem[]>([]);
  const [waiting, setWaiting] = useState<Waiting[]>([]);
  const [progress, setProgress] = useState<Record<string, Progress>>({});
  const [error, setError] = useState('');
  /** La carte d'une image envoyée quitte la liste des attendues : la confirmation reste ici. */
  const [saved, setSaved] = useState('');
  const [query, setQuery] = useState('');
  const [only, setOnly] = useState<'sans' | 'avec' | 'tous'>('sans');
  const [limit, setLimit] = useState(PAGE);

  const refresh = useCallback(async () => {
    const [hq, print] = await Promise.all([
      api<{ items: HqItem[] }>('/api/admin/print/hq'),
      api<{ panels: Waiting[] }>('/api/admin/print'),
    ]);
    setItems(hq.items);
    setWaiting(print.panels.filter((p) => p.state === 'attente' && /^Image (manquante|trop petite)/.test(p.problem)));
  }, []);

  useEffect(() => {
    Promise.all([api<{ products: AdminProduct[] }>('/api/admin/products'), refresh()])
      .then(([r]) => setProducts(r.products))
      .catch((e) => setError(e instanceof ApiError ? e.message : 'Chargement impossible.'));
  }, [refresh]);

  // Un envoi en cours s'arrête si la page est fermée : le navigateur prévient.
  const sending = Object.values(progress).some((p) => p.busy);
  useEffect(() => {
    if (!sending) return undefined;
    const stay = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', stay);
    return () => window.removeEventListener('beforeunload', stay);
  }, [sending]);

  const slots = useMemo(() => {
    const hqOf = new Map(items.map((i) => [base(i.name).toUpperCase(), i]));
    const waits = new Map<string, Waiting[]>();
    for (const w of waiting) waits.set(w.imageName, [...(waits.get(w.imageName) || []), w]);
    const list: Slot[] = [];
    const add = (code: string, panel: number, p?: AdminProduct) => {
      const name = `${code}_${panel}`;
      const w = waits.get(name) || [];
      waits.delete(name);
      list.push({
        name, code, panel, panels: PANELS[code.slice(0, 3)],
        title: p?.name.fr || '', photo: p?.images?.[0] || '', hq: hqOf.get(name) || null,
        orders: [...new Set(w.map((x) => `${x.reference}${x.sizeLabel ? ` (${x.sizeLabel})` : ''}`))],
        problem: w.find((x) => !x.problem.startsWith('Image manquante'))?.problem || '',
      });
    };
    const tableaux = (products || []).filter((p) => /^(TAB|TBR|DUO|TRI)-\d{3}$/.test(p.id)).sort((a, b) => a.id.localeCompare(b.id));
    for (const p of tableaux) for (let n = 1; n <= PANELS[p.id.slice(0, 3)]; n += 1) add(p.id, n, p);
    // Commandé, mais supprimé du catalogue depuis (ou variante choisie à la main) : il s'imprime quand même.
    for (const name of [...waits.keys()]) {
      const [code, n] = name.split('_');
      add(code, Number(n), products?.find((p) => p.id === code));
    }
    return list;
  }, [products, items, waiting]);

  const needed = slots.filter((s) => s.orders.length > 0);
  const missing = slots.filter((s) => !s.hq).length;
  const q = flat(query.trim());
  const shown = slots.filter((s) => (q
    ? flat(`${s.code} ${s.title}`).includes(q)
    : only === 'tous' || (only === 'avec') === Boolean(s.hq)));

  const report = (name: string, p: Progress) => setProgress((cur) => ({ ...cur, [name]: p }));

  async function send(file: File, name: string): Promise<boolean> {
    report(name, { text: 'Envoi…', busy: true });
    try {
      await uploadHq(file, name, (part) => report(name, { text: part < 1 ? `Envoi ${Math.round(part * 100)} %` : 'Enregistrement…', busy: true }));
      report(name, { text: 'Image enregistrée' });
      return true;
    } catch (e) {
      report(name, { text: e instanceof ApiError ? e.message : 'Envoi impossible.', bad: true });
      return false;
    }
  }

  const reload = () => refresh().catch((e) => setError(e instanceof ApiError ? e.message : 'Actualisation impossible.'));

  async function take(slot: Slot, file: File | undefined) {
    if (!file || progress[slot.name]?.busy) return;
    if (slot.hq && !window.confirm(`${slot.name} a déjà une image. La remplacer par « ${file.name} » ?`)) return;
    setSaved('');
    if (!(await send(file, slot.name))) return;
    await reload();
    setSaved(`Image de ${slot.name} enregistrée.`);
  }

  if (!products) return error ? <p className="adm-alert adm-alert--err">{error}</p> : <p className="adm-muted">Chargement…</p>;

  const card = (s: Slot) => <SlotCard key={s.name} slot={s} progress={progress[s.name]} onFile={(f) => take(s, f)} />;
  return (
    <div className="adm-stack">
      {error && <p className="adm-alert adm-alert--err">{error}</p>}

      <div className="adm-card">
        <h2 className="adm-legend">Attendues par des commandes ({needed.length})</h2>
        {saved && <p role="status" className="adm-alert adm-alert--ok" style={{ marginBottom: '.9rem' }}>{saved}</p>}
        {needed.length ? (
          <>
            <p className="adm-muted" style={{ marginBottom: '.9rem' }}>
              Cliquez sur « Choisir l’image » sous la bonne photo, ou glissez le fichier dessus. Le nom du fichier n’a pas d’importance.
            </p>
            <div className="adm-hq">{needed.map(card)}</div>
          </>
        ) : <p className="adm-muted">Toutes les commandes à imprimer ont leur image.</p>}
      </div>

      <div className="adm-card">
        <h2 className="adm-legend">Tous les tableaux</h2>
        <div className="adm-row" style={{ marginBottom: '.9rem' }}>
          <label className="adm-field">
            <span>Chercher</span>
            <input type="search" value={query} onChange={(e) => { setQuery(e.target.value); setLimit(PAGE); }} placeholder="Code ou nom" />
          </label>
          <label className="adm-field">
            <span>Afficher</span>
            <select value={only} disabled={Boolean(q)} onChange={(e) => { setOnly(e.target.value as typeof only); setLimit(PAGE); }}>
              <option value="sans">Sans image HQ ({missing})</option>
              <option value="avec">Avec image HQ ({slots.length - missing})</option>
              <option value="tous">Tous ({slots.length})</option>
            </select>
          </label>
        </div>
        <div className="adm-hq">{shown.slice(0, limit).map(card)}</div>
        {!shown.length && <p className="adm-muted">Aucun tableau trouvé.</p>}
        {shown.length > limit && (
          <button type="button" className="adm-btn" style={{ marginTop: '.9rem' }} onClick={() => setLimit(limit + PAGE)}>
            Afficher plus ({shown.length - limit})
          </button>
        )}
      </div>

      <Bulk have={new Set(items.map((i) => base(i.name).toUpperCase()))} send={send} onDone={reload} />
    </div>
  );
}

function SlotCard({ slot: s, progress, onFile }: { slot: Slot; progress?: Progress; onFile: (f: File | undefined) => void }) {
  const [over, setOver] = useState(false);
  const busy = Boolean(progress?.busy);
  return (
    <div
      className={`adm-hq__card${over ? ' is-over' : ''}`}
      onDragOver={(e) => { e.preventDefault(); setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); setOver(false); onFile(e.dataTransfer.files[0]); }}
    >
      <div className="adm-hq__pics">
        <figure>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <span className="adm-pick__thumb">{s.photo && <img src={s.photo} alt="" loading="lazy" />}</span>
          <figcaption>Photo du site</figcaption>
        </figure>
        <figure>
          {s.hq ? <Thumb key={s.hq.version} item={s.hq} /> : <span className="adm-pick__thumb adm-hq__none">Pas d’image</span>}
          <figcaption>{s.hq ? `HQ ${s.hq.width} × ${s.hq.height}` : 'HQ'}</figcaption>
        </figure>
      </div>
      <div>
        <strong>{s.code}</strong>
        {s.panels > 1 && ` · toile ${s.panel}/${s.panels} (${SIDE[s.panels][s.panel - 1]})`}
        {s.panels === 1 && s.panel > 1 && ` · variante ${s.panel}`}
        <div className="adm-small adm-muted">{s.title}</div>
        {s.orders.length > 0 && <div className="adm-small">{s.orders.join(', ')}</div>}
        {s.problem && <div className="adm-small adm-hq__bad">{s.problem}</div>}
      </div>
      <label className={`adm-btn adm-btn--sm adm-hq__btn${s.hq && !s.problem ? '' : ' adm-btn--primary'}${busy ? ' is-busy' : ''}`}>
        {s.hq ? 'Remplacer l’image' : 'Choisir l’image'}
        <input
          type="file"
          accept={HQ_ACCEPT}
          disabled={busy}
          aria-label={`Image HQ de ${s.name}`}
          onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; onFile(f); }}
        />
      </label>
      {progress && <div role="status" className={`adm-small ${progress.bad ? 'adm-hq__bad' : 'adm-hq__ok'}`}>{progress.text}</div>}
    </div>
  );
}

/** Un dossier entier : ici, c'est le nom du fichier qui dit de quel tableau il s'agit. */
function Bulk({ have, send, onDone }: { have: Set<string>; send: (f: File, name: string) => Promise<boolean>; onDone: () => Promise<void> }) {
  const [msg, setMsg] = useState('');
  const [sending, setSending] = useState(false);
  const folder = useRef<HTMLInputElement>(null);

  // « Choisir un dossier » : attribut que React ne connaît pas.
  useEffect(() => { folder.current?.setAttribute('webkitdirectory', ''); }, []);

  async function sendAll(files: File[]) {
    const images = files.filter((f) => IS_IMAGE.test(f.name));
    if (!images.length) return void setMsg('Aucune image ici.');
    const byName = new Map<string, File>();
    const unknown: string[] = [];
    const twice: string[] = [];
    let kept = 0;
    for (const f of images) {
      const name = hqNameOf(f.webkitRelativePath || f.name);
      if (!name) unknown.push(f.name);
      else if (byName.has(name)) twice.push(f.name);
      else if (have.has(name)) kept += 1;
      else byName.set(name, f);
    }
    setSending(true);
    let done = 0;
    let at = 0;
    const failed: string[] = [];
    for (const [name, f] of byName) {
      at += 1;
      setMsg(`Envoi ${at}/${byName.size} : ${f.name}…`);
      if (await send(f, name)) done += 1; else failed.push(f.name);
    }
    const some = (list: string[]) => `${list.slice(0, 5).join(', ')}${list.length > 5 ? '…' : ''}`;
    setMsg([
      `${done} image(s) ajoutée(s).`,
      kept ? `${kept} déjà en ligne, non renvoyée(s).` : '',
      twice.length ? `${twice.length} en double, ignorée(s) : ${some(twice)}.` : '',
      unknown.length ? `${unknown.length} sans code de tableau dans le nom, ignorée(s) : ${some(unknown)}. Envoyez-les sous la photo du tableau.` : '',
      failed.length ? `${failed.length} refusée(s) : ${some(failed)}.` : '',
    ].filter(Boolean).join(' '));
    setSending(false);
    await onDone();
  }

  return (
    <div className="adm-card">
      <h2 className="adm-legend">Envoyer un dossier entier</h2>
      <p className="adm-muted">Seulement si le nom des fichiers contient le code : TAB-028.jpg, DUO-007_1.png, DUO-007_2.png. Les images déjà en ligne ne sont pas remplacées.</p>
      <label className="adm-field" style={{ marginTop: '.7rem' }}>
        <span>Dossier de cet ordinateur</span>
        <input ref={folder} type="file" multiple disabled={sending} style={{ maxWidth: '100%' }} onChange={(e) => { const l = Array.from(e.target.files || []); e.target.value = ''; if (l.length) sendAll(l); }} />
      </label>
      {msg && <p role="status" className="adm-small" style={{ marginTop: '.5rem' }}>{msg}</p>}
    </div>
  );
}
