'use client';

/**
 * Le fichier ouvert : la feuille de 152 cm qu'on remplit commande après
 * commande, puis qu'on ferme (« Finaliser ») pour obtenir le PDF. Le dessin et
 * la place libre sont calculés par le serveur (backend/src/routes/print.js),
 * à partir des commandes : rien n'est enregistré à part.
 */

const WIDTH = 152;
const MAX = 499;

export type OpenPanel = {
  key: string;
  reference: string;
  code: string;
  panel: number;
  panels: number;
  problem: string;
  size: { w: number; h: number } | null;
  offset: { x: number; y: number } | null;
  image: { thumb: string } | null;
};

export type OpenState = {
  keys: string[];
  later: string[];
  blocked: string[];
  late: string[];
  height: number;
  full: boolean;
  places: { key: string; x: number; y: number; w: number; h: number; rotated: boolean }[];
  suggestions: { keys: string[]; extra: number | null }[];
};

const refs = (keys: string[]) => [...new Set(keys.map((k) => k.split(':')[0]))];
const cm = (n: number) => String(Math.round(n * 10) / 10).replace('.', ',');

export default function OpenFile({ open, panels, busy, onAdd, onRemove, onFinish }: {
  open: OpenState;
  panels: OpenPanel[];
  busy: boolean;
  onAdd: (keys: string[]) => void;
  onRemove: (keys: string[]) => void;
  onFinish: () => void;
}) {
  const by = new Map(panels.map((p) => [p.key, p]));
  const inside = [...open.keys, ...open.later, ...open.blocked];
  const left = MAX - open.height;
  const percent = Math.round((open.height / MAX) * 100);
  const name = (keys: string[]) => {
    const p = by.get(keys[0]);
    return p ? `${p.reference} · ${p.code}${keys.length > 1 ? ` (${keys.length} toiles)` : ''} · ${p.size ? `${p.size.w} × ${p.size.h} cm` : ''}` : keys[0];
  };
  // Ce qui rentre dans un vide d'abord ; ce qui ne rentre pas n'est pas une suggestion.
  const fits = open.suggestions.filter((s) => s.extra !== null).sort((a, b) => a.extra! - b.extra!);
  const wont = open.suggestions.filter((s) => s.extra === null);

  return (
    <div className="adm-card adm-open">
      <div className="adm-row">
        <h2 className="adm-h" style={{ margin: 0 }}>Fichier ouvert</h2>
        <span className="adm-muted">
          {open.keys.length
            ? `${open.keys.length} toile(s) · ${cm(open.height)} cm sur ${MAX} · reste ${cm(left)} cm de longueur`
            : 'Vide. Ajoutez des toiles prêtes, puis fermez le fichier quand il est assez rempli.'}
        </span>
        <button type="button" className="adm-btn adm-btn--primary" style={{ marginLeft: 'auto' }} disabled={busy || !open.keys.length} onClick={onFinish}>
          Finaliser (créer le PDF)
        </button>
      </div>

      {open.late.length > 0 && (
        <p className="adm-alert adm-alert--err">
          {open.late.join(', ')} : dans le fichier depuis plus de 2 jours. Pensez à le finaliser pour tenir la livraison.
        </p>
      )}
      {open.full && open.keys.length > 0 && <p className="adm-alert adm-alert--info">Le fichier est presque plein : vous pouvez le finaliser.</p>}
      {open.later.length > 0 && (
        <p className="adm-alert adm-alert--info">
          Ne rentre plus dans cette feuille, attendra le fichier suivant : {refs(open.later).join(', ')} ({open.later.length} toile(s)).
        </p>
      )}
      {open.blocked.length > 0 && (
        <p className="adm-alert adm-alert--err">
          À corriger avant l’impression : {open.blocked.map((k) => `${by.get(k)?.reference} ${by.get(k)?.code} — ${by.get(k)?.problem}`).join(' ; ')}.
        </p>
      )}

      {open.keys.length > 0 && (
        <>
          <Drawing open={open} by={by} />
          <p className="adm-hint">Feuille couchée : {WIDTH} cm de haut, la longueur va de gauche à droite. {percent} % de la longueur maximale. Partie rayée = toile perdue si vous finalisez maintenant.</p>
        </>
      )}

      {inside.length > 0 && (
        <div className="adm-row" style={{ gap: '.4rem' }}>
          {refs(inside).map((ref) => {
            const keys = inside.filter((k) => k.startsWith(`${ref}:`));
            return (
              <span key={ref} className="adm-open__chip">
                {ref} ({keys.length})
                <button type="button" disabled={busy} onClick={() => onRemove(keys)} aria-label={`Retirer ${ref} du fichier`} title="Retirer du fichier">×</button>
              </span>
            );
          })}
        </div>
      )}

      {open.suggestions.length > 0 && (
        <div>
          <h3 className="adm-legend">Peut être ajouté</h3>
          {fits.map((s) => (
            <div className="adm-row adm-open__fit" key={s.keys[0]}>
              <span>{name(s.keys)}</span>
              <span className={`adm-badge ${s.extra === 0 ? 'adm-badge--on' : 'adm-badge--off'}`}>
                {s.extra === 0 ? 'Rentre dans un vide : 0 cm en plus' : `+ ${cm(s.extra!)} cm de toile`}
              </span>
              <button type="button" className="adm-btn adm-btn--sm" disabled={busy} onClick={() => onAdd(s.keys)}>Ajouter</button>
            </div>
          ))}
          {wont.length > 0 && <p className="adm-small adm-muted">Trop grand pour la place restante : {wont.map((s) => name(s.keys)).join(' ; ')}.</p>}
        </div>
      )}
    </div>
  );
}

/** La feuille tournée d'un quart de tour vers la gauche, pour tenir en largeur à l'écran. */
function Drawing({ open, by }: { open: OpenState; by: Map<string, OpenPanel> }) {
  const align = (o: OpenPanel['offset']) => {
    const at = (v: number | undefined) => (v === undefined || (v > 0.25 && v < 0.75) ? 'Mid' : v <= 0.25 ? 'Min' : 'Max');
    return `x${at(o?.x)}Y${at(o?.y)} slice`;
  };
  return (
    <svg className="adm-open__sheet" viewBox={`-2 -2 ${MAX + 4} ${WIDTH + 4}`} role="img" aria-label={`Feuille remplie sur ${cm(open.height)} cm`}>
      <defs>
        <pattern id="perdu" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <rect width="6" height="6" fill="#fff" /><line x1="0" y1="0" x2="0" y2="6" stroke="#d8cdb8" strokeWidth="2" />
        </pattern>
      </defs>
      <rect x="0" y="0" width={MAX} height={WIDTH} fill="none" stroke="#b9ab90" strokeDasharray="4 3" />
      <rect x="0" y="0" width={open.height} height={WIDTH} fill="url(#perdu)" stroke="#8a7a5c" />
      {open.places.map((pl) => {
        const p = by.get(pl.key);
        // Coin haut-gauche de la toile une fois la feuille couchée.
        const X = pl.y;
        const Y = WIDTH - pl.x - pl.w;
        const text = `${p?.reference} ${p?.code} ${p?.panel}/${p?.panels}`;
        return (
          <g key={pl.key}>
            <title>{`${text} — ${p?.size?.w} × ${p?.size?.h} cm`}</title>
            <rect x={X} y={Y} width={pl.h} height={pl.w} fill="#e9e1d0" />
            {p?.image && (pl.rotated
              // Tournée à droite sur la feuille, à gauche à l'écran : elle est droite.
              ? <image href={p.image.thumb} x={X} y={Y} width={pl.h} height={pl.w} preserveAspectRatio={align(p.offset)} />
              : <image href={p.image.thumb} width={pl.w} height={pl.h} preserveAspectRatio={align(p.offset)} transform={`translate(${X} ${Y + pl.w}) rotate(-90)`} />)}
            <rect x={X} y={Y} width={pl.h} height={pl.w} fill="none" stroke="#14120f" strokeWidth=".8" />
          </g>
        );
      })}
    </svg>
  );
}
