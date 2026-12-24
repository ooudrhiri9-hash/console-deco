'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import AdminShell from '@/admin/AdminShell';
import OpenFile, { type OpenState } from '@/admin/OpenFile';
import PrintPicker from '@/admin/PrintPicker';
import { api, ApiError, getToken } from '@/admin/client';
import { HQ_ACCEPT, hqNameOf, uploadHq } from '@/admin/hqImages';
import { dateTime } from '@/admin/format';
import { apiUrl } from '@/config/api';

/**
 * Impression des tableaux : la liste des toiles à imprimer (commandes
 * confirmées / expédiées), la création du fichier pour l'imprimeur
 * (feuille 152 cm, voir backend/src/lib/print.js) et la bibliothèque HQ.
 */

type Panel = {
  key: string;
  reference: string;
  status: string;
  orderDate: string;
  customer: string;
  code: string;
  name: string;
  panel: number;
  panels: number;
  unit: number;
  qty: number;
  sizeLabel: string;
  fauxCadre: boolean;
  frame: string;
  colour: string;
  state: 'attente' | 'pret' | 'ouvert' | 'fichier' | 'imprime';
  problem: string;
  size: { w: number; h: number } | null;
  dpi: number;
  offset: { x: number; y: number } | null;
  sheet: string | null;
  imageName: string;
  chosen: boolean;
  image: { width: number; height: number; thumb: string } | null;
};

type Sheet = {
  id: string;
  name: string;
  createdAt: string;
  status: 'en-cours' | 'pret' | 'erreur' | 'imprime';
  width: number;
  height: number;
  area: number;
  bytes?: number;
  error?: string;
  items: { key: string; reference: string; code: string; panel: string }[];
};

type HqItem = { name: string; code: string; panel: number; width: number; height: number; bytes: number };

const STATE: Record<Panel['state'], { label: string; cls: string }> = {
  attente: { label: 'Attend l’image', cls: 'adm-badge--warn' },
  pret: { label: 'Prête', cls: 'adm-badge--on' },
  ouvert: { label: 'Dans le fichier ouvert', cls: 'adm-badge--on' },
  fichier: { label: 'Dans un PDF', cls: 'adm-badge--off' },
  imprime: { label: 'Imprimée', cls: 'adm-badge--off' },
};

const SHEET_STATE: Record<Sheet['status'], string> = {
  'en-cours': 'Fichier en préparation…',
  pret: 'Prêt à imprimer',
  erreur: 'Erreur',
  imprime: 'Imprimé',
};

const mb = (b?: number) => (b ? `${(b / 1024 / 1024).toFixed(b > 10 * 1024 * 1024 ? 0 : 1)} Mo` : '');

export default function ImpressionPage() {
  return (
    <AdminShell title="Impression">
      <ImpressionView />
    </AdminShell>
  );
}

function ImpressionView() {
  const [panels, setPanels] = useState<Panel[]>([]);
  const [sheets, setSheets] = useState<Sheet[]>([]);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState<OpenState | null>(null);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  /** Dernières toiles marquées imprimées : un clic par erreur s'annule. */
  const [undo, setUndo] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      const r = await api<{ panels: Panel[]; sheets: Sheet[]; open: OpenState }>('/api/admin/print');
      setPanels(r.panels);
      setSheets(r.sheets);
      setOpen(r.open);
      setPicked((cur) => new Set([...cur].filter((k) => r.panels.some((p) => p.key === k))));
      setError('');
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Chargement impossible.');
    }
    setLoading(false);
  }, []);

  useEffect(() => { load(); }, [load]);

  // Un PDF se prépare en arrière-plan : on revient voir toutes les 4 s.
  const preparing = sheets.some((s) => s.status === 'en-cours');
  useEffect(() => {
    if (!preparing) return undefined;
    const t = window.setInterval(() => load(true), 4000);
    return () => { window.clearInterval(t); setInfo(''); };
  }, [preparing, load]);

  const ready = panels.filter((p) => p.state === 'pret');
  const waiting = panels.filter((p) => p.state === 'attente');
  const pickedPanels = panels.filter((p) => picked.has(p.key));
  const pickedReady = pickedPanels.filter((p) => p.state === 'pret');
  const pickedArea = pickedPanels.reduce((s, p) => s + (p.size ? (p.size.w * p.size.h) / 1e4 : 0), 0);

  // Une toile dont le PDF se prépare ne se coche pas : son état va changer.
  const rendering = new Set(sheets.filter((s) => s.status === 'en-cours').flatMap((s) => s.items.map((i) => i.key)));
  const toggleAll = (keys: string[], on: boolean) => setPicked((cur) => {
    const next = new Set(cur);
    keys.forEach((k) => (on ? next.add(k) : next.delete(k)));
    return next;
  });
  const toggle = (key: string) => setPicked((cur) => {
    const next = new Set(cur);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });

  async function openAction(path: string, body: unknown, done: string) {
    setBusy(true);
    setInfo('');
    setUndo([]);
    try {
      await api(path, { method: 'POST', body });
      await load(true);
      setInfo(done);
    } catch (e) {
      await load(true);
      setError(e instanceof ApiError ? e.message : 'Action impossible.');
    }
    setBusy(false);
    window.scrollTo({ top: 0, behavior: 'smooth' }); // le message est en haut
  }
  const addToOpen = async (keys: string[]) => {
    await openAction('/api/admin/print/open', { keys }, `${keys.length} toile(s) ajoutée(s) au fichier ouvert.`);
    setPicked((cur) => new Set([...cur].filter((k) => !keys.includes(k))));
  };
  const removeFromOpen = (keys: string[]) => openAction('/api/admin/print/open', { keys, remove: true }, `${keys.length} toile(s) retirée(s) du fichier.`);
  const finishOpen = () => {
    if (!open) return;
    const later = open.later.length ? ` ${open.later.length} toile(s) resteront pour le fichier suivant.` : '';
    if (!window.confirm(`Fermer ce fichier et créer le PDF : ${open.keys.length} toile(s), 152 × ${open.height} cm ?${later}`)) return;
    openAction('/api/admin/print/open/finish', { keys: open.keys, height: open.height }, 'Fichier fermé. Préparation du PDF…');
  };

  async function setPrinted(keys: string[], printed: boolean) {
    setBusy(true);
    setInfo('');
    setUndo([]);
    try {
      await api('/api/admin/print/panels/status', { method: 'POST', body: { keys, status: printed ? 'imprime' : null } });
      await load(true);
      setInfo(printed ? `${keys.length} toile(s) marquée(s) comme imprimée(s).` : `Annulé : ${keys.length} toile(s) de retour dans la liste.`);
      setUndo(printed ? keys : []);
    } catch (e) {
      await load(true);
      setError(e instanceof ApiError ? e.message : 'Modification impossible.');
    }
    setBusy(false);
    window.scrollTo({ top: 0, behavior: 'smooth' }); // le message est en haut
  }
  const markPicked = () => {
    const where: Partial<Record<Panel['state'], string>> = { ouvert: ' (fichier ouvert)', fichier: ' (dans un PDF)' };
    const lines = pickedPanels.map((p) => `• ${p.reference}  ${p.code}${p.panels > 1 ? ` ${p.panel}/${p.panels}` : ''}${p.size ? `  ${p.size.w} × ${p.size.h} cm` : ''}${where[p.state] || ''}`);
    if (!window.confirm(`Ces ${lines.length} toile(s) sont vraiment imprimées ? Elles sortent de la liste.\n\n${lines.join('\n')}`)) return;
    setPrinted(pickedPanels.map((p) => p.key), true);
  };
  const markOrder = (keys: string[], ref: string) => {
    if (window.confirm(`Les tableaux de ${ref} ont déjà été imprimés (à la main) ? Ils sortent de la liste.`)) setPrinted(keys, true);
  };

  async function sheetAction(s: Sheet, action: 'printed' | 'delete') {
    const q = action === 'printed'
      ? `Marquer ${s.name} comme imprimé ? Ses ${s.items.length} tableaux sortent de la liste.`
      : `Annuler ${s.name} ? Le PDF est supprimé et ses tableaux redeviennent « prêts ».`;
    if (!window.confirm(q)) return;
    setUndo([]);
    setInfo('');
    try {
      if (action === 'printed') await api(`/api/admin/print/sheets/${s.id}/printed`, { method: 'POST' });
      else await api(`/api/admin/print/sheets/${s.id}`, { method: 'DELETE' });
      await load(true);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Action impossible.');
    }
  }

  async function download(s: Sheet) {
    setUndo([]);
    setInfo(`Téléchargement de ${s.name} (${mb(s.bytes)})…`);
    try {
      const res = await fetch(apiUrl(`/api/admin/print/sheets/${s.id}/pdf`), { headers: { Authorization: `Bearer ${getToken()}` } });
      if (!res.ok) throw new Error();
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement('a');
      a.href = url;
      a.download = s.name;
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      setInfo('');
    } catch {
      setError('Téléchargement impossible.');
      setInfo('');
    }
  }

  async function recrop(p: Panel, offset: { x: number; y: number }) {
    setPanels((list) => list.map((x) => (x.key === p.key ? { ...x, offset } : x)));
    try {
      await api('/api/admin/print/panels', { method: 'PATCH', body: { key: p.key, offset } });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Recadrage impossible.');
    }
  }

  // Les panneaux groupés par commande, dans l'ordre d'arrivée.
  const orders = useMemo(() => {
    const map = new Map<string, Panel[]>();
    for (const p of panels) {
      if (!map.has(p.reference)) map.set(p.reference, []);
      map.get(p.reference)!.push(p);
    }
    return [...map.entries()];
  }, [panels]);

  return (
    <div className="adm-stack">
      {error && <p className="adm-alert adm-alert--err">{error}</p>}
      {info && (
        <p className="adm-alert adm-alert--info">
          {info}{' '}
          {undo.length > 0 && <button type="button" className="adm-btn adm-btn--sm" disabled={busy} onClick={() => setPrinted(undo, false)}>Annuler</button>}
        </p>
      )}

      <div className="adm-card">
        <div className="adm-row">
          <span className="adm-muted">
            {panels.length} toile(s) à suivre : {ready.length} prête(s), {waiting.length} attend(ent) l’image.
          </span>
          <button type="button" className="adm-btn adm-btn--sm" style={{ marginLeft: 'auto' }} onClick={() => setPicked(new Set(ready.map((p) => p.key)))} disabled={!ready.length}>
            Cocher les prêtes
          </button>
          <button type="button" className="adm-btn adm-btn--sm" onClick={() => setPicked(new Set())} disabled={!picked.size}>Décocher</button>
          <button type="button" className="adm-btn" onClick={() => load()}>Actualiser</button>
        </div>
        <p style={{ marginTop: '.6rem' }}>Cochez des toiles : les boutons « Marquer comme imprimées » et « Ajouter au fichier ouvert » apparaissent en bas de l’écran.</p>
        <p className="adm-hint" style={{ marginTop: '.5rem' }}>
          Feuille 152 cm de large, 4 cm de marge, 7 cm entre les tableaux, coupée 4 cm sous le dernier ; 499 cm de long au plus.
          Faux cadre : +7 cm. Caisse américaine : taille exacte.
        </p>
      </div>

      {open && <OpenFile open={open} panels={panels} busy={busy} onAdd={addToOpen} onRemove={removeFromOpen} onFinish={finishOpen} />}

      {sheets.length > 0 && <Sheets sheets={sheets} onDownload={download} onAction={sheetAction} />}

      {loading ? (
        <p className="adm-muted">Chargement…</p>
      ) : !orders.length ? (
        <p className="adm-muted">Aucun tableau à imprimer. Les commandes apparaissent ici quand elles passent « Confirmée ».</p>
      ) : (
        orders.map(([ref, list]) => (
          <div className="adm-card" key={ref}>
            <div className="adm-row">
              <label className="adm-check">
                <input
                  type="checkbox"
                  checked={list.every((p) => picked.has(p.key))}
                  disabled={list.some((p) => rendering.has(p.key))}
                  onChange={(e) => toggleAll(list.map((p) => p.key), e.target.checked)}
                  aria-label={`Cocher toute la commande ${ref}`}
                />
                <strong>{ref}</strong>
              </label>
              <span className="adm-muted">{list[0].customer}</span>
              <span className="adm-badge adm-badge--off">{list[0].status === 'expediee' ? 'Expédiée' : 'Confirmée'}</span>
              <span className="adm-small adm-muted">{dateTime(list[0].orderDate)}</span>
              <span style={{ marginLeft: 'auto' }} />
              {list.some((p) => p.state !== 'fichier') && (
                <PrintPicker
                  reference={ref}
                  small
                  onChanged={() => load(true)}
                  onAdded={(n) => { load(true); setInfo(`${n} toile(s) ajoutée(s) au fichier ouvert.`); }}
                />
              )}
              {list.some((p) => p.state !== 'fichier') && (
                <button
                  type="button"
                  className="adm-btn adm-btn--sm"
                  disabled={busy}
                  onClick={() => markOrder(list.filter((p) => p.state !== 'fichier').map((p) => p.key), ref)}
                >
                  Déjà imprimée
                </button>
              )}
            </div>
            <div className="adm-tablewrap">
              <table className="adm-table" style={{ marginTop: '.6rem' }}>
                <tbody>
                  {list.map((p) => (
                    <PanelRow key={p.key} p={p} picked={picked.has(p.key)} locked={rendering.has(p.key)} onToggle={() => toggle(p.key)} onCrop={(o) => recrop(p, o)} />
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ))
      )}

      {picked.size > 0 && (
        <div className="adm-row adm-pickbar">
          <strong>{picked.size} toile(s) cochée(s)</strong>
          <span className="adm-muted">{pickedArea.toFixed(2)} m² de toile</span>
          <span style={{ marginLeft: 'auto' }} />
          <button type="button" className="adm-btn" disabled={busy} onClick={markPicked}>
            Marquer comme imprimées ({picked.size})
          </button>
          <button type="button" className="adm-btn adm-btn--primary" disabled={!pickedReady.length || busy} onClick={() => addToOpen(pickedReady.map((p) => p.key))}>
            Ajouter au fichier ouvert{pickedReady.length > 0 && ` (${pickedReady.length})`}
          </button>
        </div>
      )}

      <HqLibrary missing={[...new Set(waiting.filter((p) => p.problem.startsWith('Image manquante')).map((p) => `${p.imageName}.jpg`))]} onChange={() => load(true)} />
    </div>
  );
}

function PanelRow({ p, picked, locked, onToggle, onCrop }: { p: Panel; picked: boolean; locked: boolean; onToggle: () => void; onCrop: (o: { x: number; y: number }) => void }) {
  const st = STATE[p.state];
  return (
    <tr>
      <td style={{ width: 28 }}>
        <input type="checkbox" checked={picked} disabled={locked} onChange={onToggle} aria-label={`Cocher ${p.code} ${p.panel}`} />
      </td>
      <td style={{ width: 120 }}>
        {p.image ? <CropPreview p={p} /> : <div className="adm-thumb" style={{ width: 90, height: 110 }} />}
      </td>
      <td>
        <div><strong>{p.code}</strong> {p.panels > 1 && <>panneau {p.panel}/{p.panels}</>} {p.qty > 1 && <span className="adm-muted">(exemplaire {p.unit}/{p.qty})</span>}</div>
        <div className="adm-small">{p.name}</div>
        <div className="adm-small adm-muted">
          Commandé {p.sizeLabel || '?'} · {p.frame}{p.colour ? ` ${p.colour}` : ''}
          {p.size && <> · <strong>imprimé {p.size.w} × {p.size.h} cm</strong></>}
          {p.dpi > 0 && <> · {p.dpi} dpi</>}
        </div>
        {p.chosen && <div className="adm-small">Image choisie : <strong>{p.imageName}</strong></div>}
        {p.problem && <div className="adm-small" style={{ color: 'var(--danger)' }}>{p.problem}</div>}
      </td>
      <td style={{ width: 190 }}>
        <span className={`adm-badge ${st.cls}`}>{st.label}</span>
        {p.image && p.size && (p.state === 'pret' || p.state === 'ouvert') && <CropButtons p={p} onCrop={onCrop} />}
      </td>
    </tr>
  );
}

/** Partie de l'image gardée, en % de la vignette (même calcul que le serveur). */
function cropRect(p: Panel) {
  if (!p.image || !p.size) return null;
  const { width: W, height: H } = p.image;
  const a = p.size.w / p.size.h;
  const ox = p.offset?.x ?? 0.5;
  const oy = p.offset?.y ?? 0.5;
  if (W / H > a) {
    const cw = (H * a) / W;
    return { left: (1 - cw) * ox, top: 0, width: cw, height: 1, axis: 'x' as const };
  }
  const ch = W / a / H;
  return { left: 0, top: (1 - ch) * oy, width: 1, height: ch, axis: 'y' as const };
}

function CropPreview({ p }: { p: Panel }) {
  const r = cropRect(p);
  return (
    <div style={{ position: 'relative', display: 'inline-block', lineHeight: 0, overflow: 'hidden', borderRadius: 4 }}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={p.image!.thumb} alt="" style={{ maxWidth: 110, maxHeight: 130, display: 'block', borderRadius: 4 }} />
      {r && (r.width < 0.995 || r.height < 0.995) && (
        <span
          title="Partie imprimée"
          style={{
            position: 'absolute', left: `${r.left * 100}%`, top: `${r.top * 100}%`, width: `${r.width * 100}%`, height: `${r.height * 100}%`,
            boxShadow: '0 0 0 999px rgba(255,255,255,.55)', outline: '2px solid #b08a3e', outlineOffset: -2,
          }}
        />
      )}
    </div>
  );
}

function CropButtons({ p, onCrop }: { p: Panel; onCrop: (o: { x: number; y: number }) => void }) {
  const r = cropRect(p);
  if (!r || (r.width > 0.98 && r.height > 0.98)) return <div className="adm-small adm-muted" style={{ marginTop: '.4rem' }}>Pas de recadrage</div>;
  const cur = r.axis === 'x' ? (p.offset?.x ?? 0.5) : (p.offset?.y ?? 0.5);
  const set = (v: number) => onCrop(r.axis === 'x' ? { x: v, y: p.offset?.y ?? 0.5 } : { x: p.offset?.x ?? 0.5, y: v });
  const labels = r.axis === 'x' ? ['Gauche', 'Centre', 'Droite'] : ['Haut', 'Centre', 'Bas'];
  return (
    <div style={{ marginTop: '.4rem' }}>
      <div className="adm-small adm-muted">Partie gardée</div>
      <div className="adm-row" style={{ gap: '.25rem' }}>
        {[0, 0.5, 1].map((v, i) => (
          <button key={v} type="button" className={`adm-btn adm-btn--sm${Math.abs(cur - v) < 0.01 ? ' adm-btn--primary' : ''}`} onClick={() => set(v)}>
            {labels[i]}
          </button>
        ))}
      </div>
    </div>
  );
}

function Sheets({ sheets, onDownload, onAction }: {
  sheets: Sheet[];
  onDownload: (s: Sheet) => void;
  onAction: (s: Sheet, a: 'printed' | 'delete') => void;
}) {
  const [showOld, setShowOld] = useState(false);
  const shown = showOld ? sheets : sheets.filter((s) => s.status !== 'imprime');
  return (
    <div className="adm-card">
      <div className="adm-row">
        <h2 className="adm-h" style={{ margin: 0 }}>PDF pour l’imprimeur</h2>
        <label className="adm-check" style={{ marginLeft: 'auto' }}>
          <input type="checkbox" checked={showOld} onChange={(e) => setShowOld(e.target.checked)} /> Voir les imprimés
        </label>
      </div>
      {!shown.length && <p className="adm-muted" style={{ marginTop: '.5rem' }}>Aucun PDF en attente.</p>}
      <div className="adm-tablewrap">
        <table className="adm-table" style={{ marginTop: '.5rem' }}>
          <tbody>
            {shown.map((s) => (
              <tr key={s.id}>
                <td>
                  <strong>{s.name}</strong>
                  <div className="adm-small adm-muted">{dateTime(s.createdAt)} · {s.items.length} toile(s) · {[...new Set(s.items.map((i) => i.reference))].join(', ')}</div>
                </td>
                <td className="adm-num">{s.width} × {s.height} cm<div className="adm-small adm-muted">{s.area.toFixed(2)} m² {mb(s.bytes)}</div></td>
                <td>
                  <span className={`adm-badge ${s.status === 'pret' ? 'adm-badge--on' : s.status === 'erreur' ? 'adm-badge--danger' : 'adm-badge--off'}`}>{SHEET_STATE[s.status]}</span>
                  {s.error && <div className="adm-small" style={{ color: 'var(--danger)' }}>{s.error}</div>}
                </td>
                <td>
                  <div className="adm-row adm-row--end" style={{ gap: '.4rem' }}>
                    {(s.status === 'pret' || s.status === 'imprime') && <button type="button" className="adm-btn adm-btn--sm" onClick={() => onDownload(s)}>Télécharger</button>}
                    {s.status === 'pret' && <button type="button" className="adm-btn adm-btn--sm adm-btn--primary" onClick={() => onAction(s, 'printed')}>Imprimé</button>}
                    {s.status !== 'en-cours' && s.status !== 'imprime' && <button type="button" className="adm-btn adm-btn--sm adm-btn--danger" onClick={() => onAction(s, 'delete')}>Annuler</button>}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function HqLibrary({ missing, onChange }: { missing: string[]; onChange: () => void }) {
  const [items, setItems] = useState<HqItem[] | null>(null);
  const [msg, setMsg] = useState('');
  const [sending, setSending] = useState(false);
  const folder = useRef<HTMLInputElement>(null);

  // « Choisir un dossier » : attribut que React ne connaît pas.
  useEffect(() => { folder.current?.setAttribute('webkitdirectory', ''); }, []);

  const load = useCallback(async () => {
    try {
      setItems((await api<{ items: HqItem[] }>('/api/admin/print/hq')).items);
    } catch {
      setItems([]);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  async function send(files: File[], replace: boolean) {
    const images = files.filter((f) => /\.(jpe?g|png|webp|tiff?)$/i.test(f.name));
    if (!images.length) return void setMsg('Aucune image ici.');
    const have = new Set((items || []).map((i) => i.name.replace(/\.jpe?g$/i, '')));
    const byName = new Map<string, File>();
    const unknown: string[] = [];
    const twice: string[] = [];
    let kept = 0;
    for (const f of images) {
      const name = hqNameOf(f.webkitRelativePath || f.name);
      if (!name) unknown.push(f.name);
      else if (byName.has(name)) twice.push(f.name);
      else if (!replace && have.has(name)) kept += 1;
      else byName.set(name, f);
    }
    setSending(true);
    const done: string[] = [];
    const failed: string[] = [];
    let at = 0;
    for (const [name, f] of byName) {
      at += 1;
      setMsg(`Envoi ${at}/${byName.size} : ${f.name}…`);
      try {
        await uploadHq(f, name);
        done.push(f.name);
      } catch (e) {
        failed.push(`${f.name} : ${e instanceof ApiError ? e.message : 'échec'}`);
      }
    }
    const some = (list: string[]) => `${list.slice(0, 5).join(', ')}${list.length > 5 ? '…' : ''}`;
    setMsg([
      `${done.length} image(s) ajoutée(s).`,
      kept ? `${kept} déjà en ligne, non renvoyée(s).` : '',
      twice.length ? `${twice.length} en double, ignorée(s) : ${some(twice)}.` : '',
      unknown.length ? `${unknown.length} sans code de tableau dans le nom, ignorée(s) : ${some(unknown)}. Utilisez « Choisir les images » sur la commande.` : '',
      ...failed,
    ].filter(Boolean).join(' '));
    setSending(false);
    await load();
    onChange();
  }

  const codes = items ? new Set(items.map((i) => i.code)).size : 0;
  return (
    <div className="adm-card">
      <h2 className="adm-h" style={{ margin: 0 }}>Bibliothèque HQ</h2>
      <p className="adm-muted" style={{ marginTop: '.4rem' }}>
        {items ? `${items.length} image(s) pour ${codes} tableau(x).` : 'Chargement…'} Pour une commande, utilisez « Choisir les images » : le nom du fichier n’a pas d’importance.
        Pour en envoyer beaucoup d’un coup, le nom doit contenir le code (TAB-028.jpg, DUO-007_2.png).
      </p>
      {missing.length > 0 && (
        <p className="adm-small" style={{ marginTop: '.4rem' }}>
          Manquantes pour les commandes : <strong>{missing.join(', ')}</strong>
        </p>
      )}
      <div className="adm-row" style={{ marginTop: '.6rem' }}>
        <label className="adm-field">
          <span>Un dossier entier (seulement les nouvelles images)</span>
          <input ref={folder} type="file" style={{ maxWidth: '100%' }} multiple disabled={sending || !items} onChange={(e) => { const l = Array.from(e.target.files || []); e.target.value = ''; if (l.length) send(l, false); }} />
        </label>
        <label className="adm-field">
          <span>Des fichiers (remplacent les anciennes)</span>
          <input type="file" style={{ maxWidth: '100%' }} accept={HQ_ACCEPT} multiple disabled={sending || !items} onChange={(e) => { const l = Array.from(e.target.files || []); e.target.value = ''; if (l.length) send(l, true); }} />
        </label>
        {msg && <span className="adm-small">{msg}</span>}
      </div>
    </div>
  );
}
