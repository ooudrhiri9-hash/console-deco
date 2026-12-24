/**
 * Impression des tableaux : de la commande confirmée au fichier pour l'imprimeur.
 *
 * Chaque toile d'une commande est un « panneau » (un duo en donne 2, un trio 3,
 * une quantité 2 les double). Son image vient de la bibliothèque HQ du serveur,
 * un fichier par panneau nommé <CODE>_<n>.jpg (TAB-028_1.jpg, DUO-007_2.jpg) :
 * chaque tableau est amélioré une fois, puis réutilisé pour toutes les commandes.
 *
 * Statut d'un panneau, enregistré dans order.print[clé] :
 *   (rien) → « attend l'image » ou « prêt » selon la bibliothèque
 *   ouvert  → dans le fichier ouvert, qu'on remplit commande après commande
 *   fichier → posé dans une feuille (PDF) pas encore imprimée
 *   imprime → fini, il sort de la liste
 * Indépendant du statut de livraison (« expédiée »).
 *
 * Règles de la feuille (docs/print-process-logic.pdf, validées par le client) :
 * largeur 152 cm, 4 cm de marge sur les 4 côtés, 7 cm entre les tableaux,
 * faux cadre = taille commandée + 7 cm au total, caisse américaine = taille
 * exacte, l'image remplit le format (recadrée, jamais déformée), feuille de
 * départ 499 cm coupée à 4 cm sous le dernier tableau ; plus long = 2 feuilles.
 */
import fs from 'node:fs';
import path from 'node:path';
import { env, ROOT } from '../env.js';

export const SHEET = { width: 152, maxHeight: 499, margin: 4, gap: 7, fauxCadre: 7 };
/** Résolution du fichier : assez pour une toile vue à distance, sans gonfler le PDF (l'imprimeur facture au poids). */
export const TARGET_DPI = 150;
/** En dessous, l'image se verra floue : le panneau reste « attend l'image ». */
export const MIN_DPI = 60;

export const PRINT_DIR = env('PRINT_DIR', path.join(ROOT, '.data', 'print'));
export const HQ_DIR = path.join(PRINT_DIR, 'hq');
export const SHEET_DIR = path.join(PRINT_DIR, 'sheets');
export const THUMB_DIR = path.join(PRINT_DIR, 'thumbs');
for (const d of [HQ_DIR, SHEET_DIR, THUMB_DIR]) fs.mkdirSync(d, { recursive: true });

/** TAB = rectangulaire, TBR = carré, DUO, TRI. Les consoles (CNS, TBS) ne s'impriment pas. */
const PANELS = { TAB: 1, TBR: 1, DUO: 2, TRI: 3 };
export const isTableau = (code) => Boolean(PANELS[String(code).slice(0, 3)]);
export const IMAGE_NAME = /^((?:TAB|TBR|DUO|TRI)-\d{3})_([1-3])$/;
export const HQ_NAME = /^((?:TAB|TBR|DUO|TRI)-\d{3})_([1-3])\.jpe?g$/i;
export const hqFile = (code, n) => path.join(HQ_DIR, `${code}_${n}.jpg`);

/**
 * Le client peut modifier sa commande (« Modifier ma commande ») : la ligne 0
 * peut devenir un autre tableau. L'état d'impression porte donc la signature
 * de la toile (code, format, encadrement) ; s'il ne correspond plus, la toile
 * est à réimprimer. L'image choisie reste, elle a sa propre vérification.
 */
export function currentPrint(entry, sig) {
  if (!entry) return null;
  if (!entry.sig || entry.sig === sig) return entry;
  return entry.image ? { image: entry.image, imageFor: entry.imageFor } : null;
}

const option = (item, id) => (item.options || []).find((o) => o.id === id);

/**
 * Les panneaux d'une ligne de commande, ou [] si ce n'est pas un tableau.
 * Le format vient toujours de la commande : l'option « dimensions » (« 60x100 »,
 * « 2x60x100 »…) ou « sur-mesure » (par toile), qui la remplace.
 */
export function panelsOfItem(order, item, line) {
  if (!isTableau(item.id)) return [];
  const count = PANELS[item.id.slice(0, 3)];
  const dims = option(item, 'dimensions');
  const m = String(dims?.valueId || '').match(/^(?:(\d)x)?(\d+(?:\.\d+)?)x(\d+(?:\.\d+)?)$/);
  const custom = option(item, 'sur-mesure');
  const width = custom ? Number(custom.custom?.width) || null : m ? Number(m[2]) : null;
  const height = custom ? Number(custom.custom?.height) || null : m ? Number(m[3]) : null;
  const faux = option(item, 'encadrement')?.valueId === 'faux-cadre';
  const colour = faux ? '' : (option(item, 'cadre')?.label?.fr || '');
  const sig = [item.id, `${width}x${height}`, faux ? 'faux' : 'caisse'].join('|');
  const out = [];
  for (let unit = 1; unit <= Math.max(1, item.qty || 1); unit += 1) {
    for (let n = 1; n <= count; n += 1) {
      const key = `${order.reference}:${line}:${unit}:${n}`;
      out.push({
        key,
        reference: order.reference,
        status: order.status,
        orderDate: order.createdAt,
        customer: order.customer?.name || '',
        code: item.id,
        name: item.name?.fr || item.id,
        panel: n,
        panels: count,
        unit,
        qty: item.qty || 1,
        width,
        height,
        sizeLabel: (custom || dims)?.label?.fr || '',
        fauxCadre: faux,
        frame: faux ? 'Faux cadre' : 'Caisse américaine',
        colour,
        sig,
        print: currentPrint(order.print?.[key], sig),
      });
    }
  }
  return out;
}

/** L'image HQ d'un panneau : celle choisie dans l'admin, sinon celle du tableau commandé. */
export function imageOf(p) {
  const m = String(p.print?.image || '').match(IMAGE_NAME);
  // Tableau changé dans la commande depuis le choix : l'image choisie ne vaut plus.
  return m && p.print.imageFor === p.code ? { code: m[1], n: Number(m[2]), chosen: true } : { code: p.code, n: p.panel, chosen: false };
}

/** Commandes dont les tableaux peuvent partir à l'impression. */
export const PRINTABLE_STATUSES = ['confirmee', 'expediee'];

export function panelsOfOrders(orders) {
  return orders
    .filter((o) => PRINTABLE_STATUSES.includes(o.status))
    .flatMap((o) => (o.items || []).flatMap((item, line) => panelsOfItem(o, item, line)))
    .sort((a, b) => String(a.orderDate).localeCompare(String(b.orderDate)));
}

/**
 * Taille imprimée en cm, dans le sens de l'image : un tableau paysage
 * (Harmony 3600×2272) vendu « 80 × 120 » s'imprime 120 de large.
 */
export function printSize(p, imageWidth, imageHeight) {
  if (!p.width || !p.height) return null;
  const e = p.fauxCadre ? SHEET.fauxCadre : 0;
  let w = p.width + e;
  let h = p.height + e;
  if (imageWidth && imageHeight && (imageWidth > imageHeight) !== (w > h) && w !== h) [w, h] = [h, w];
  return { w, h };
}

/** Résolution obtenue si l'image remplit le format (recadrée). */
export function dpiFor(size, imageWidth, imageHeight) {
  if (!size || !imageWidth) return 0;
  return Math.floor(Math.min(imageWidth / (size.w / 2.54), imageHeight / (size.h / 2.54)));
}

/* ------------------------------------------------------------------ */
/* Placement : même méthode que impression/planche.py (le fichier du 19-12). */

/** Pose « en bas à gauche » dans une bande de largeur R (espaces compris). */
function pose(order, R) {
  const placed = [];
  for (const [i, w, h] of order) {
    if (w > R + 1e-9) return null;
    const ys = [...new Set([0, ...placed.map((p) => p.y + p.h)])].sort((a, b) => a - b);
    const xs = [...new Set([0, ...placed.map((p) => p.x + p.w)])].sort((a, b) => a - b);
    let done = false;
    for (const y of ys) {
      const x = xs.find((cx) => cx + w <= R + 1e-9 && placed.every((p) => cx >= p.x + p.w - 1e-9
        || cx + w <= p.x + 1e-9 || y >= p.y + p.h - 1e-9 || y + h <= p.y + 1e-9));
      if (x !== undefined) { placed.push({ i, x, y, w, h }); done = true; break; }
    }
    if (!done) return null;
  }
  return { length: Math.max(...placed.map((p) => p.y + p.h)), placed };
}

/** Petit générateur déterministe : la même liste donne toujours la même feuille. */
function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; };
}

/**
 * Meilleure disposition trouvée (tableaux tournés de 90° quand ça gagne de la
 * place). sizes = [{w, h}] en cm. → { width, height, places: [{i, x, y, w, h, rotated}] } ou null.
 */
export function layout(sizes, tries = 4000, start = null) {
  const { width, margin, gap } = SHEET;
  const R = width - 2 * margin + gap;
  const P = sizes.map((s, i) => [i, s.w + gap, s.h + gap]);
  const rand = rng(1);
  let best = start ? pose(start, R) : null;
  for (let n = 0; n < tries; n += 1) {
    const base = n < 40 ? [...P].sort((a, b) => b[1] * b[2] - a[1] * a[2]) : shuffle(P, rand);
    const turned = base.map(([i, a, b]) => (n > 0 && rand() < 0.5 ? [i, b, a] : [i, a, b]));
    const r = pose(turned, R);
    if (r && (!best || r.length < best.length - 1e-9)) best = r;
  }
  return best && finish(best, sizes);
}

function finish(best, sizes) {
  const { width, margin, gap } = SHEET;
  return {
    width,
    seq: best.placed.map(({ i, w, h }) => [i, w, h]), // l'ordre de pose, pour y ajouter des toiles
    height: best.length - gap + 2 * margin,
    places: best.placed.map(({ i, x, y, w, h }) => ({
      i, x: x + margin, y: y + margin, w: w - gap, h: h - gap,
      rotated: Math.abs(w - gap - sizes[i].w) > 1e-6,
    })),
  };
}

function shuffle(list, rand) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** Plus large que la feuille, même tourné : impossible à poser. */
export const tooWide = (s) => Math.min(s.w, s.h) > SHEET.width - 2 * SHEET.margin;

/**
 * Ajoute des toiles à une feuille déjà composée : d'abord dans les vides de la
 * feuille telle quelle, puis en réarrangeant tout si cela raccourcit.
 */
export function addTo(base, sizes, added) {
  if (!base) return layout([...sizes, ...added], 600);
  const { width, margin, gap } = SHEET;
  const R = width - 2 * margin + gap;
  const all = [...sizes, ...added];
  let best = null;
  for (let mask = 0; mask < 2 ** added.length; mask += 1) {
    const extra = added.map((s, k) => {
      const [w, h] = mask & (1 << k) ? [s.h, s.w] : [s.w, s.h];
      return [sizes.length + k, w + gap, h + gap];
    });
    const r = pose([...base.seq, ...extra], R);
    if (r && (!best || r.length < best.length - 1e-9)) best = r;
  }
  const kept = best && finish(best, all);
  if (kept && kept.height <= base.height + 1e-6) return kept; // rentre dans un vide : rien à gagner
  return layout(all, 600, kept?.seq);
}

/**
 * Remplit UNE feuille avec le fichier ouvert. lots = [[panneau, …], …] : un duo
 * ou un trio reste ensemble. Ce qui ne rentre pas attend le fichier suivant.
 * → { lay, list, later } ; lay.places[k].i est l'indice dans list.
 */
export function fillSheet(lots) {
  const queue = [...lots];
  let lay = null;
  let list = [];
  const later = [];
  while (queue.length) {
    const lot = queue.shift();
    const next = addTo(lay, list.map((p) => p.size), lot.map((p) => p.size));
    if (next && next.height <= SHEET.maxHeight + 1e-6) { lay = next; list = [...list, ...lot]; }
    // Un lot trop long pour une feuille vide : ses toiles une par une.
    else if (!list.length && lot.length > 1) queue.unshift(...lot.map((p) => [p]));
    else later.push(...lot);
  }
  if (lay) lay = layout(list.map((p) => p.size), 3000, lay.seq);
  return { lay, list, later };
}

/** Longueur de toile en plus pour poser ce lot (0 = dans un vide), ou null s'il ne rentre pas. */
export function extraLength(lay, list, lot) {
  const next = addTo(lay, list.map((p) => p.size), lot.map((p) => p.size));
  if (!next || next.height > SHEET.maxHeight + 1e-6) return null;
  return Math.max(0, Math.round((next.height - (lay?.height || 0)) * 10) / 10);
}

/** Les toiles d'un même tableau (et du même exemplaire) vont ensemble. */
export function lotsOf(panels) {
  const map = new Map();
  for (const p of panels) {
    const id = p.key.split(':').slice(0, 3).join(':');
    if (!map.has(id)) map.set(id, []);
    map.get(id).push(p);
  }
  return [...map.values()];
}
