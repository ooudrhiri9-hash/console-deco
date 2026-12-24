'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from '@/components/Link';
import AdminShell from '@/admin/AdminShell';
import { Thumb } from '@/admin/PrintPicker';
import { api, ApiError } from '@/admin/client';
import { HQ_ACCEPT, uploadHq } from '@/admin/hqImages';
import type { AdminProduct } from '@/admin/types';

/**
 * Images à faire : une commande confirmée arrive, son tableau n'a pas encore
 * d'image pour l'imprimeur. Une ligne par toile, dans l'ordre du travail :
 * photo et texte pour ChatGPT, upscaler, envoi de l'image finale. La toile
 * devient alors « prête » sur la page Impression, pour toutes les commandes
 * suivantes aussi. Les images déjà faites sont rangées en bas, fermées.
 */

type HqItem = { name: string; code: string; panel: number; width: number; height: number; bytes: number; version: number };
type Waiting = { reference: string; imageName: string; state: string; problem: string; sizeLabel: string; size: { w: number; h: number } | null };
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
  /** Taille imprimée, pour la forme demandée à ChatGPT. */
  size: { w: number; h: number } | null;
};
type Progress = { text: string; bad?: boolean; busy?: boolean };

const PANELS: Record<string, number> = { TAB: 1, TBR: 1, DUO: 2, TRI: 3 };
const SIDE: Record<number, string[]> = { 2: ['gauche', 'droite'], 3: ['gauche', 'milieu', 'droite'] };
const flat = (s: string) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const base = (file: string) => file.replace(/\.jpe?g$/i, '');
const MAX = 40;

/** Le texte à coller dans ChatGPT avec la photo du site (le tableau y est accroché dans une pièce). */
function chatgptText(s: Slot): string {
  const which = s.panels === 1 ? 'the painting' : `only the ${s.panel === 1 ? 'LEFT' : s.panel === s.panels ? 'RIGHT' : 'MIDDLE'} painting of the set of ${s.panels}`;
  const [a, b] = s.size ? [Math.min(s.size.w, s.size.h), Math.max(s.size.w, s.size.h)] : [0, 0];
  const shape = !a ? 'Output aspect ratio: the same as the painting in the photo.'
    : a === b ? 'Output aspect ratio: square.'
      : `Output aspect ratio: short side to long side = ${a}:${b}, in the same orientation (portrait or landscape) as in the photo, without stretching anything.`;
  return `This photo shows a painting hanging in a room. Recreate ${which} as a clean, flat, high-resolution print file for a large canvas print. `
    + 'Artwork only, seen straight on, filling the whole image edge to edge: no frame, no wall, no furniture, no shadow, no border. '
    + 'Keep it IDENTICAL to the photo: same composition, same shapes in the same positions, same colours. Do not add, remove, move or invent anything. '
    + `Only remove blur and noise, and render sharp, clean detail and natural canvas texture. ${shape} Use the highest resolution available.`;
}

/** La photo du site en JPEG, sous le code du tableau. */
async function downloadPhoto(s: Slot) {
  const res = await fetch(s.photo);
  if (!res.ok) throw new Error();
  const img = await createImageBitmap(await res.blob());
  const canvas = document.createElement('canvas');
  canvas.width = img.width;
  canvas.height = img.height;
  canvas.getContext('2d')!.drawImage(img, 0, 0);
  const a = document.createElement('a');
  a.href = canvas.toDataURL('image/jpeg', 0.95);
  a.download = `${s.code}.jpg`;
  a.click();
}

export default function ImagesHqPage() {
  return (
    <AdminShell title="Images à faire">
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
        size: w.find((x) => x.size)?.size || null,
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
            <strong>{needed.length} image(s) à faire</strong> pour les commandes confirmées. Chaque image se fait une seule fois : elle sert ensuite à toutes les commandes du même tableau.
          </p>
          {needed.map((s) => <Todo key={s.name} slot={s} progress={progress[s.name]} onFile={(f) => take(s, f)} />)}
        </>
      ) : <p className="adm-alert adm-alert--ok">Rien à faire : toutes les commandes confirmées ont leur image.</p>}

      <details className="adm-card">
        <summary className="adm-hq__more">Images déjà faites ({done.length})</summary>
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

/** Une image à faire : la photo, la commande, et les trois étapes. */
function Todo({ slot: s, progress, onFile }: RowProps) {
  const [over, setOver] = useState(false);
  const [note, setNote] = useState('');
  async function copy() {
    try {
      await navigator.clipboard.writeText(chatgptText(s));
      setNote('Texte copié : collez-le dans ChatGPT avec la photo.');
    } catch {
      setNote('Copie impossible dans ce navigateur.');
    }
  }
  return (
    <section
      className={`adm-card adm-todo${over ? ' is-over' : ''}`}
      aria-label={s.name}
      onDragOver={(e) => { e.preventDefault(); setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); setOver(false); onFile(e.dataTransfer.files[0]); }}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {s.photo ? <img className="adm-todo__photo" src={s.photo} alt="" loading="lazy" /> : <span className="adm-todo__photo" />}
      <div className="adm-todo__body">
        <h2>{s.code}{canvasName(s)}</h2>
        <p className="adm-muted">{s.title}</p>
        <p className="adm-small">Commande {s.orders.join(', ')}</p>
        {s.problem && <p className="adm-small adm-hq__bad">{s.problem} : refaites-la plus grande.</p>}
        <ol className="adm-todo__steps">
          <li>
            <span>Donnez la photo et le texte à ChatGPT</span>
            <span className="adm-row">
              <button type="button" className="adm-btn" disabled={!s.photo} onClick={() => downloadPhoto(s).then(() => setNote('Photo téléchargée.'), () => setNote('Téléchargement impossible.'))}>Télécharger la photo</button>
              <button type="button" className="adm-btn" onClick={copy}>Copier le texte</button>
            </span>
            {note && <small role="status">{note}</small>}
          </li>
          <li><span>Passez le résultat dans l’upscaler</span></li>
          <li>
            <span>Envoyez l’image finale ici</span>
            <FileButton slot={s} busy={progress?.busy} label="Envoyer l’image finale" primary onFile={onFile} />
            <Status progress={progress} />
          </li>
        </ol>
      </div>
    </section>
  );
}

/** Une image déjà faite, ou un tableau cherché par son code. */
function Done({ slot: s, progress, onFile }: RowProps) {
  return (
    <div className="adm-hq__card">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {s.hq ? <Thumb key={s.hq.version} item={s.hq} /> : <span className="adm-pick__thumb">{s.photo && <img src={s.photo} alt="" loading="lazy" />}</span>}
      <div>
        <strong>{s.code}</strong>{canvasName(s)}
        <div className="adm-small adm-muted">{s.title}</div>
        <div className={`adm-small ${s.hq ? 'adm-hq__ok' : 'adm-muted'}`}>{s.hq ? 'Image faite' : 'Pas encore faite'}</div>
      </div>
      <FileButton slot={s} busy={progress?.busy} label={s.hq ? 'Remplacer' : 'Envoyer l’image finale'} onFile={onFile} />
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
        aria-label={`Image finale de ${slot.name}`}
        onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; onFile(f); }}
      />
    </label>
  );
}
