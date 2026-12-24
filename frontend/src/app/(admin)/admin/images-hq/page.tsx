'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from '@/components/Link';
import AdminShell from '@/admin/AdminShell';
import { Thumb } from '@/admin/PrintPicker';
import { api, ApiError } from '@/admin/client';
import { HQ_ACCEPT, uploadHq } from '@/admin/hqImages';
import type { AdminProduct } from '@/admin/types';

/**
 * Images à envoyer : les tableaux des commandes confirmées qui n'ont pas encore
 * leur image haute qualité. L'associé a ces images sur son ordinateur : un
 * bouton par toile, il choisit le fichier, quel que soit son nom. La toile
 * devient « prête » sur la page Impression, pour les commandes suivantes aussi.
 * Les images déjà envoyées sont rangées en bas, fermées.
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
const flat = (s: string) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const base = (file: string) => file.replace(/\.jpe?g$/i, '');
const MAX = 40;

export default function ImagesHqPage() {
  return (
    <AdminShell title="Images à envoyer">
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
  const done = slots.filter((s) => s.hq);
  const q = flat(query.trim());
  const shown = q ? slots.filter((s) => flat(`${s.code} ${s.title}`).includes(q)) : done;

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
    setSaved(`${slot.code}${slot.panels > 1 ? ` toile ${slot.panel}/${slot.panels}` : ''} : image enregistrée.`);
  }

  if (!products) return error ? <p className="adm-alert adm-alert--err">{error}</p> : <p className="adm-muted">Chargement…</p>;

  return (
    <div className="adm-stack">
      {error && <p className="adm-alert adm-alert--err">{error}</p>}
      {saved && <p role="status" className="adm-alert adm-alert--ok">{saved} <Link href="/admin/impression/">Voir la page Impression</Link></p>}

      {needed.length ? (
        <>
          <p>
            <strong>{needed.length} image(s) à envoyer</strong> pour les commandes confirmées. Cliquez sur « Choisir l’image », puis prenez le fichier sur votre ordinateur. Son nom n’a pas d’importance.
          </p>
          <div className="adm-hq adm-hq--todo">
            {needed.map((s) => <Todo key={s.name} slot={s} progress={progress[s.name]} onFile={(f) => take(s, f)} />)}
          </div>
        </>
      ) : <p className="adm-alert adm-alert--ok">Rien à envoyer : toutes les commandes confirmées ont leur image.</p>}

      <details className="adm-card">
        <summary className="adm-hq__more">Images déjà envoyées ({done.length})</summary>
        <label className="adm-field" style={{ margin: '.9rem 0' }}>
          <span>Chercher un tableau, même sans commande</span>
          <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Code ou nom" />
        </label>
        <div className="adm-hq">
          {shown.slice(0, MAX).map((s) => <Done key={s.name} slot={s} progress={progress[s.name]} onFile={(f) => take(s, f)} />)}
        </div>
        {!shown.length && <p className="adm-muted">Aucun tableau trouvé.</p>}
        {shown.length > MAX && <p className="adm-muted" style={{ marginTop: '.7rem' }}>{shown.length - MAX} autre(s) : précisez la recherche.</p>}
      </details>
    </div>
  );
}

type RowProps = { slot: Slot; progress?: Progress; onFile: (f: File | undefined) => void };

const canvasName = (s: Slot) => (s.panels > 1 ? `, toile de ${SIDE[s.panels][s.panel - 1]}` : s.panel > 1 ? `, variante ${s.panel}` : '');

/** Une image à envoyer : la photo du site pour reconnaître le tableau, la commande, un bouton. */
function Todo({ slot: s, progress, onFile }: RowProps) {
  const [over, setOver] = useState(false);
  return (
    <section
      className={`adm-hq__card${over ? ' is-over' : ''}`}
      aria-label={s.name}
      onDragOver={(e) => { e.preventDefault(); setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); setOver(false); onFile(e.dataTransfer.files[0]); }}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <span className="adm-pick__thumb">{s.photo && <img src={s.photo} alt="" loading="lazy" />}</span>
      <div>
        <strong>{s.code}{canvasName(s)}</strong>
        <div className="adm-small adm-muted">{s.title}</div>
        {s.orders.map((o) => <div key={o} className="adm-small">{o}</div>)}
        {s.problem && <div className="adm-small adm-hq__bad">{s.problem} : choisissez-en une plus grande.</div>}
      </div>
      <FileButton slot={s} busy={progress?.busy} label="Choisir l’image" primary onFile={onFile} />
      <Status progress={progress} />
    </section>
  );
}

/** Une image déjà envoyée, ou un tableau cherché par son code. */
function Done({ slot: s, progress, onFile }: RowProps) {
  return (
    <div className="adm-hq__card">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {s.hq ? <Thumb key={s.hq.version} item={s.hq} /> : <span className="adm-pick__thumb">{s.photo && <img src={s.photo} alt="" loading="lazy" />}</span>}
      <div>
        <strong>{s.code}</strong>{canvasName(s)}
        <div className="adm-small adm-muted">{s.title}</div>
        <div className={`adm-small ${s.hq ? 'adm-hq__ok' : 'adm-muted'}`}>{s.hq ? 'Image envoyée' : 'Pas encore d’image'}</div>
      </div>
      <FileButton slot={s} busy={progress?.busy} label={s.hq ? 'Remplacer' : 'Choisir l’image'} onFile={onFile} />
      <Status progress={progress} />
    </div>
  );
}

const Status = ({ progress }: { progress?: Progress }) => (progress
  ? <div role="status" className={`adm-small ${progress.bad ? 'adm-hq__bad' : 'adm-hq__ok'}`}>{progress.text}</div>
  : null);

function FileButton({ slot, busy = false, label, primary = false, onFile }: { slot: Slot; busy?: boolean; label: string; primary?: boolean; onFile: (f: File | undefined) => void }) {
  return (
    <label className={`adm-btn adm-hq__btn${primary ? ' adm-btn--primary' : ''}${busy ? ' is-busy' : ''}`}>
      {label}
      <input
        type="file"
        accept={HQ_ACCEPT}
        disabled={busy}
        aria-label={`Choisir l’image de ${slot.name}`}
        onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; onFile(f); }}
      />
    </label>
  );
}
