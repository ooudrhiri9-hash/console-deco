'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import AdminShell from '@/admin/AdminShell';
import { Thumb } from '@/admin/PrintPicker';
import { api, ApiError } from '@/admin/client';
import { HQ_ACCEPT, uploadHq } from '@/admin/hqImages';
import type { AdminProduct } from '@/admin/types';

/**
 * Images HQ : la bibliothèque. Tous les tableaux du site, chacun avec son image
 * haute qualité ajoutée à la main depuis cet ordinateur (le nom du fichier n'a
 * pas d'importance). Quand on crée un fichier d'impression, chaque tableau
 * confirmé y trouve son image tout seul, par son code.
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
const SIDE: Record<number, string[]> = { 2: ['de gauche', 'de droite'], 3: ['de gauche', 'du milieu', 'de droite'] };
const flat = (s: string) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const base = (file: string) => file.replace(/\.jpe?g$/i, '');
const PAGE = 60;
type Filter = 'tous' | 'sans' | 'avec';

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
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('tous');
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

  const done = slots.filter((s) => s.hq).length;
  const q = flat(query.trim());
  const shown = slots.filter((s) => (filter === 'tous' || (filter === 'avec') === Boolean(s.hq))
    && (!q || flat(`${s.code} ${s.title}`).includes(q)));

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
    if (await send(file, slot.name)) await reload();
  }

  if (!products) return error ? <p className="adm-alert adm-alert--err">{error}</p> : <p className="adm-muted">Chargement…</p>;

  const FILTERS: [Filter, string][] = [['tous', `Tous (${slots.length})`], ['sans', `Sans image (${slots.length - done})`], ['avec', `Avec image (${done})`]];
  return (
    <div className="adm-stack">
      {error && <p className="adm-alert adm-alert--err">{error}</p>}
      <p>Ajoutez ici l’image haute qualité de chaque tableau. Quand vous créez un fichier d’impression, les tableaux confirmés prennent leur image automatiquement.</p>

      <div className="adm-row">
        <label className="adm-field">
          <span>Chercher un tableau</span>
          <input type="search" value={query} onChange={(e) => { setQuery(e.target.value); setLimit(PAGE); }} placeholder="Code ou nom" />
        </label>
        <div className="adm-row" role="group" aria-label="Afficher" style={{ alignSelf: 'flex-end' }}>
          {FILTERS.map(([id, label]) => (
            <button key={id} type="button" className={`adm-btn${filter === id ? ' adm-btn--primary' : ''}`} aria-pressed={filter === id} onClick={() => { setFilter(id); setLimit(PAGE); }}>{label}</button>
          ))}
        </div>
      </div>

      <div className="adm-hq">
        {shown.slice(0, limit).map((s) => <Card key={s.name} slot={s} progress={progress[s.name]} onFile={(f) => take(s, f)} />)}
      </div>
      {!shown.length && <p className="adm-muted">Aucun tableau trouvé.</p>}
      {shown.length > limit && <div><button type="button" className="adm-btn" onClick={() => setLimit(limit + PAGE)}>Afficher plus ({shown.length - limit})</button></div>}
    </div>
  );
}

const canvasName = (s: Slot) => (s.panels > 1 ? `, toile ${SIDE[s.panels][s.panel - 1]}` : s.panel > 1 ? `, variante ${s.panel}` : '');

/** Un tableau : son image HQ si elle est là, sinon la photo du site pour le reconnaître. */
function Card({ slot: s, progress, onFile }: { slot: Slot; progress?: Progress; onFile: (f: File | undefined) => void }) {
  const [over, setOver] = useState(false);
  const busy = Boolean(progress?.busy);
  return (
    <section
      className={`adm-hq__card${over ? ' is-over' : ''}`}
      aria-label={s.name}
      onDragOver={(e) => { e.preventDefault(); setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); setOver(false); onFile(e.dataTransfer.files[0]); }}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {s.hq ? <Thumb key={s.hq.version} item={s.hq} /> : <span className="adm-pick__thumb">{s.photo && <img src={s.photo} alt="" loading="lazy" />}</span>}
      <div>
        <strong>{s.code}{canvasName(s)}</strong>
        <div className="adm-small adm-muted">{s.title}</div>
        <span className={`adm-badge ${s.hq ? 'adm-badge--on' : 'adm-badge--off'}`}>{s.hq ? 'Image HQ ajoutée' : 'Pas d’image HQ'}</span>
        {!s.hq && s.orders.length > 0 && <div className="adm-small adm-hq__bad">Commandé : {s.orders.join(', ')}</div>}
        {s.problem && <div className="adm-small adm-hq__bad">{s.problem} : ajoutez-en une plus grande.</div>}
      </div>
      <label className={`adm-btn adm-hq__btn${s.hq ? '' : ' adm-btn--primary'}${busy ? ' is-busy' : ''}`}>
        {s.hq ? 'Remplacer' : 'Ajouter l’image'}
        <input
          type="file"
          accept={HQ_ACCEPT}
          disabled={busy}
          aria-label={`Image HQ de ${s.name}`}
          onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; onFile(f); }}
        />
      </label>
      {progress && <div role="status" className={`adm-small ${progress.bad ? 'adm-hq__bad' : 'adm-hq__ok'}`}>{progress.text}</div>}
    </section>
  );
}
