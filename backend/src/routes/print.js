/**
 * Admin : impression des tableaux (page /admin/impression).
 *
 *   GET    /api/admin/print                 panneaux à imprimer + feuilles récentes
 *   PATCH  /api/admin/print/panels          { key, offset:{x,y} }  recadrage, ou { key, image:'DUO-007_2'|null }  image choisie
 *   POST   /api/admin/print/panels/status   { keys, status: 'imprime'|null }  « déjà imprimé » / annuler
 *   POST   /api/admin/print/open            { keys, remove? }  ajoute au fichier ouvert (ou en retire)
 *   POST   /api/admin/print/open/finish     { keys, height }  ferme le fichier ouvert : PDF fait en arrière-plan
 *   GET    /api/admin/print/sheets/:id/pdf  télécharge le PDF
 *   POST   /api/admin/print/sheets/:id/printed   « Imprimé » : ses panneaux sortent de la liste
 *   DELETE /api/admin/print/sheets/:id      annule la feuille, ses panneaux reviennent « prêts »
 *   GET    /api/admin/print/hq              la bibliothèque HQ
 *   GET    /api/admin/print/hq/:name/thumb  vignette d'une image HQ
 *   POST   /api/admin/print/hq              ajoute / remplace une image ; `name` = <CODE>_<n>, le fichier garde le nom qu'il veut
 *                                           (gros fichier : en morceaux, avec `upload`, `offset` et `total`)
 *
 * Voir lib/print.js pour les règles.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { Router } from 'express';
import multer from 'multer';
import sharp from 'sharp';
import { requireAdmin } from '../auth.js';
import { store } from '../store/index.js';
import { withOrderLock } from '../lib/parcels.js';
import {
  HQ_DIR, HQ_NAME, IMAGE_NAME, MIN_DPI, PRINT_DIR, SHEET, SHEET_DIR, THUMB_DIR,
  currentPrint, dpiFor, extraLength, fillSheet, hqFile, imageOf, lotsOf, panelsOfOrders, panelsOfItem, printSize, tooWide,
} from '../lib/print.js';
import { buildSheetPdf } from '../lib/printPdf.js';

export const printRoutes = Router();

// Une image HQ remplacée garde le même nom : sharp ne doit garder ni l'ancienne en mémoire, ni son fichier ouvert.
sharp.cache(false);

/* ---------------- bibliothèque HQ ---------------- */

const metaCache = new Map(); // fichier -> { mtime, width, height }

async function imageInfo(code, n) {
  const file = hqFile(code, n);
  let stat;
  try { stat = await fsp.stat(file); } catch { return null; }
  const cached = metaCache.get(file);
  if (cached && cached.mtime === stat.mtimeMs) return cached;
  const m = await sharp(file, { limitInputPixels: false }).metadata();
  const info = { file, mtime: stat.mtimeMs, width: m.width, height: m.height, bytes: stat.size };
  metaCache.set(file, info);
  return info;
}

/** Petite vignette (data URL) : l'admin envoie son jeton en en-tête, une <img src> ne le pourrait pas. */
async function thumb(code, n, info) {
  const out = path.join(THUMB_DIR, `${code}_${n}-${Math.round(info.mtime)}.webp`);
  try { return `data:image/webp;base64,${(await fsp.readFile(out)).toString('base64')}`; } catch { /* à faire */ }
  const buf = await sharp(info.file, { limitInputPixels: false }).resize(260, 260, { fit: 'inside' }).webp({ quality: 70 }).toBuffer();
  await fsp.writeFile(out, buf);
  return `data:image/webp;base64,${buf.toString('base64')}`;
}

/* ---------------- feuilles ---------------- */

const sheetJson = (id) => path.join(SHEET_DIR, `${id}.json`);
const sheetPdf = (id) => path.join(SHEET_DIR, `${id}.pdf`);
const SAFE_ID = /^[a-z0-9-]+$/;

/** Feuilles dont le PDF est en cours dans CE processus. */
const rendering = new Set();

async function readSheet(id) {
  if (!SAFE_ID.test(id)) return null;
  try {
    const sheet = JSON.parse(await fsp.readFile(sheetJson(id), 'utf8'));
    // L'API a redémarré pendant la préparation : personne ne finira ce PDF, on doit pouvoir l'annuler.
    if (sheet.status === 'en-cours' && !rendering.has(id)) {
      sheet.status = 'erreur';
      sheet.error = 'Préparation interrompue. Annulez ce fichier puis recréez-le.';
    }
    return sheet;
  } catch { return null; }
}
const saveSheet = (s) => fsp.writeFile(sheetJson(s.id), JSON.stringify(s, null, 1));

async function listSheets() {
  const files = (await fsp.readdir(SHEET_DIR)).filter((f) => f.endsWith('.json'));
  const all = (await Promise.all(files.map((f) => readSheet(f.slice(0, -5))))).filter(Boolean);
  return all.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 30);
}

/** « fichier-20-12-2026.pdf », puis -2, -3… le même jour. */
async function sheetName() {
  const d = new Intl.DateTimeFormat('fr-FR', { timeZone: 'Africa/Casablanca', day: '2-digit', month: '2-digit', year: 'numeric' })
    .format(new Date()).replace(/\//g, '-');
  const taken = new Set((await listSheets()).map((s) => s.name));
  for (let k = 1; ; k += 1) {
    const name = `fichier-${d}${k > 1 ? `-${k}` : ''}.pdf`;
    if (!taken.has(name)) return name;
  }
}

/** Met à jour order.print pour une liste de panneaux (verrou par commande). */
async function setPanels(keys, patchOf) {
  const byRef = new Map();
  for (const key of keys) {
    const ref = key.split(':')[0];
    if (!byRef.has(ref)) byRef.set(ref, []);
    byRef.get(ref).push(key);
  }
  for (const [ref, list] of byRef) {
    await withOrderLock(ref, async () => {
      const order = await store.orders.get(ref);
      if (!order) return;
      const print = { ...(order.print || {}) };
      const sigs = new Map((order.items || []).flatMap((item, line) => panelsOfItem(order, item, line)).map((p) => [p.key, p.sig]));
      for (const key of list) {
        // Toile retirée de la commande par le client : plus rien à suivre.
        if (!sigs.has(key)) { delete print[key]; continue; }
        const { sig: _s, ...cur } = currentPrint(print[key], sigs.get(key)) || {};
        const next = patchOf(cur);
        if (next && Object.keys(next).length) print[key] = { ...next, sig: sigs.get(key) }; else delete print[key];
      }
      await store.orders.update(ref, { print });
    });
  }
}

/** Le panneau quitte la feuille `id` et redevient « prêt » (les autres réglages, comme le recadrage, restent). */
const leaveSheet = (id) => (cur) => {
  if (cur.sheet !== id) return Object.keys(cur).length ? cur : null;
  const { status: _s, sheet: _f, addedAt: _a, ...rest } = cur;
  return Object.keys(rest).length ? rest : null;
};

/** Les PDF se font l'un après l'autre : quelques images de 100 Mpx suffisent à remplir la mémoire. */
let queue = Promise.resolve();
function render(sheet) {
  rendering.add(sheet.id);
  queue = queue.then(async () => {
    try {
      const pdf = await buildSheetPdf(sheet);
      await fsp.writeFile(sheetPdf(sheet.id), pdf);
      sheet.status = 'pret';
      sheet.bytes = pdf.length;
      sheet.readyAt = new Date().toISOString();
    } catch (e) {
      console.error('[print sheet]', sheet.id, e);
      sheet.status = 'erreur';
      sheet.error = String(e.message || e).slice(0, 300);
      await setPanels(sheet.items.map((i) => i.key), leaveSheet(sheet.id));
    }
    await saveSheet(sheet);
  }).catch((e) => console.error('[print sheet]', sheet.id, e)).finally(() => rendering.delete(sheet.id));
  return queue;
}

/* ---------------- routes ---------------- */

async function panelsWithState({ all = false, ref = '' } = {}) {
  const orders = ref ? [await store.orders.get(ref)].filter(Boolean) : await store.orders.all();
  const panels = panelsOfOrders(orders);
  const out = [];
  for (const p of panels) {
    const state = ['imprime', 'fichier', 'ouvert'].includes(p.print?.status) ? p.print.status : null;
    if (state === 'imprime' && !all) continue;
    const img = imageOf(p);
    const imageName = `${img.code}_${img.n}`;
    const info = await imageInfo(img.code, img.n);
    const size = printSize(p, info?.width, info?.height);
    const dpi = dpiFor(size, info?.width, info?.height);
    let problem = '';
    if (!size) problem = 'Format inconnu (taille sur mesure ?)';
    else if (!info) problem = `Image manquante : ${imageName}.jpg`;
    else if (tooWide(size)) problem = `Plus large que la feuille (${SHEET.width} cm)`;
    else if (dpi < MIN_DPI) problem = `Image trop petite (${dpi} dpi)`;
    out.push({
      ...p,
      print: undefined,
      offset: p.print?.offset || null,
      sheet: p.print?.sheet || null,
      addedAt: p.print?.addedAt || null,
      state: state || (problem ? 'attente' : 'pret'),
      problem,
      imageName,
      chosen: img.chosen,
      size,
      dpi,
      image: info ? { width: info.width, height: info.height, thumb: await thumb(img.code, img.n, info) } : null,
    });
  }
  return out;
}

/* ---------------- fichier ouvert ---------------- */

/** Au-delà, une commande attend trop (livraison promise en 2 à 3 jours). */
const WAIT_DAYS = 2;
const FULL = 0.9;
const pause = () => new Promise((r) => { setImmediate(r); });
// null, pas '' : sans aucune toile prête, l'identifiant calculé est justement ''.
let openCache = { id: null, value: null };

const usable = (p) => !p.problem;
const compose = (panels) => fillSheet(lotsOf(panels
  .filter((p) => p.state === 'ouvert' && usable(p))
  .sort((a, b) => String(a.addedAt).localeCompare(String(b.addedAt)) || a.key.localeCompare(b.key))));

/**
 * Le fichier ouvert n'est pas enregistré : il se recalcule à partir des
 * commandes. Une commande annulée ou modifiée est donc toujours à jour.
 */
async function openFile(panels) {
  const part = (p) => [p.key, p.state, p.problem, p.addedAt, p.size?.w, p.size?.h].join('|');
  const id = panels.filter((p) => p.state === 'ouvert' || p.state === 'pret').map(part).join('\n');
  if (openCache.id === id) return { ...openCache.value, late: lateOrders(panels) };

  const { lay, list, later } = compose(panels);
  const suggestions = [];
  for (const lot of lotsOf(panels.filter((p) => p.state === 'pret')).slice(0, 40)) {
    await pause(); // la boutique répond entre deux calculs
    const extra = extraLength(lay, list, lot);
    suggestions.push({ keys: lot.map((p) => p.key), extra });
  }
  const value = {
    keys: list.map((p) => p.key),
    later: later.map((p) => p.key),
    blocked: panels.filter((p) => p.state === 'ouvert' && !usable(p)).map((p) => p.key),
    height: lay ? Math.round(lay.height * 10) / 10 : 0,
    full: Boolean(later.length) || (lay ? lay.height >= SHEET.maxHeight * FULL : false),
    places: lay ? lay.places.map(({ i, ...pl }) => ({ key: list[i].key, ...pl })) : [],
    suggestions,
  };
  openCache = { id, value };
  return { ...value, late: lateOrders(panels) };
}

const lateOrders = (panels) => [...new Set(panels
  .filter((p) => p.state === 'ouvert' && Date.now() - Date.parse(p.addedAt) > WAIT_DAYS * 864e5)
  .map((p) => p.reference))];

/** Ajouts, retraits et fermeture passent un par un : un double clic ne fait pas deux fichiers. */
let turn = Promise.resolve();
const oneAtATime = (work) => (req, res) => {
  turn = turn.then(() => work(req, res)).catch((e) => {
    console.error('[print open]', e);
    if (!res.headersSent) res.status(500).json({ error: 'Erreur serveur' });
  });
};

const notReadyNames = (list) => list.map((p) => `${p.reference} ${p.code} ${p.panel}/${p.panels}`).join(', ');

printRoutes.get('/print', requireAdmin, async (req, res) => {
  try {
    const [panels, sheets] = await Promise.all([panelsWithState({ all: req.query.all === '1', ref: String(req.query.ref || '') }), listSheets()]);
    res.json({ panels, sheets, rules: SHEET, open: req.query.ref ? null : await openFile(panels) });
  } catch (e) {
    console.error('[print list]', e);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

const validKey = (k) => typeof k === 'string' && /^CMD-[A-Z0-9]+:\d+:\d+:\d$/.test(k);

/** L'admin choisit une autre image HQ pour une toile (la taille, elle, reste celle de la commande). */
async function chooseImage(req, res, key, image) {
  const m = image === null ? null : String(image).match(IMAGE_NAME);
  if (!validKey(key) || (image !== null && !m)) return void res.status(400).json({ error: 'Image invalide.' });
  if (m && !(await imageInfo(m[1], Number(m[2])))) return void res.status(404).json({ error: 'Cette image n’est plus dans la bibliothèque.' });
  const order = await store.orders.get(key.split(':')[0]);
  const panel = order && panelsOfOrders([order]).find((p) => p.key === key);
  if (!panel) return void res.status(404).json({ error: 'Cette toile n’est plus à imprimer, actualisez.' });
  let locked = false;
  await setPanels([key], (cur) => {
    if (cur.status && cur.status !== 'ouvert') { locked = true; return cur; }
    // Le recadrage allait avec l'ancienne image.
    const { offset: _o, image: _i, imageFor: _f, ...rest } = cur;
    const next = m ? { ...rest, image, imageFor: panel.code } : rest;
    return Object.keys(next).length ? next : null;
  });
  if (locked) return void res.status(409).json({ error: 'Cette toile est déjà dans un fichier ou imprimée.' });
  res.json({ ok: true });
}

printRoutes.patch('/print/panels', requireAdmin, async (req, res) => {
  const { key, offset, image } = req.body || {};
  if (image !== undefined) return void chooseImage(req, res, key, image);
  const clamp = (v) => Math.min(1, Math.max(0, Number(v)));
  if (!validKey(key) || !offset || !Number.isFinite(Number(offset.x)) || !Number.isFinite(Number(offset.y))) {
    return void res.status(400).json({ error: 'Recadrage invalide.' });
  }
  await setPanels([key], (cur) => ({ ...cur, offset: { x: clamp(offset.x), y: clamp(offset.y) } }));
  res.json({ ok: true });
});

/** Un PDF dont toutes les toiles sont imprimées est imprimé lui aussi. */
async function closePrintedSheets(sheets) {
  for (const sheet of sheets) {
    const orders = await Promise.all([...new Set(sheet.items.map((i) => i.reference))].map((ref) => store.orders.get(ref)));
    const print = Object.assign({}, ...orders.map((o) => o?.print || {}));
    if (sheet.status !== 'pret' || !sheet.items.every((i) => print[i.key]?.status === 'imprime')) continue;
    await saveSheet({ ...sheet, status: 'imprime', printedAt: new Date().toISOString() });
  }
}

printRoutes.post('/print/panels/status', requireAdmin, oneAtATime(async (req, res) => {
  const { keys, status } = req.body || {};
  if (!Array.isArray(keys) || !keys.length || !keys.every(validKey) || !['imprime', null].includes(status ?? null)) {
    return void res.status(400).json({ error: 'Demande invalide.' });
  }
  const sheets = (await listSheets()).filter((s) => s.items.some((i) => keys.includes(i.key)));
  if (status) {
    if (sheets.some((s) => s.status === 'en-cours')) {
      return void res.status(409).json({ error: 'Un PDF avec ces toiles est en préparation. Attendez qu’il soit prêt.' });
    }
    // `was` : d'où vient la toile (fichier ouvert, PDF), pour pouvoir annuler un clic par erreur.
    await setPanels(keys, (cur) => {
      if (cur.status === 'imprime') return cur;
      const { status: was, sheet, addedAt, was: _w, ...rest } = cur;
      return { ...rest, status, printedAt: new Date().toISOString(), ...(was && { was: { status: was, ...(sheet && { sheet }), ...(addedAt && { addedAt }) } }) };
    });
    await closePrintedSheets(sheets);
  } else {
    const back = new Set();
    await setPanels(keys, (cur) => {
      if (cur.status !== 'imprime') return Object.keys(cur).length ? cur : null;
      const { status: _s, sheet: _f, addedAt: _a, printedAt: _p, was, ...rest } = cur;
      // Le PDF a pu être supprimé entre-temps : la toile redevient alors simplement prête.
      const keep = was && (!was.sheet || sheets.some((s) => s.id === was.sheet)) ? was : null;
      if (keep?.sheet) back.add(keep.sheet);
      const next = { ...rest, ...keep };
      return Object.keys(next).length ? next : null;
    });
    for (const s of sheets) {
      if (s.status === 'imprime' && back.has(s.id)) await saveSheet({ ...s, status: 'pret', printedAt: undefined });
    }
  }
  res.json({ ok: true });
}));

printRoutes.post('/print/open', requireAdmin, oneAtATime(async (req, res) => {
  const { keys, remove } = req.body || {};
  if (!Array.isArray(keys) || !keys.length || !keys.every(validKey)) {
    return void res.status(400).json({ error: 'Cochez au moins un tableau.' });
  }
  if (remove) {
    await setPanels(keys, (cur) => {
      if (cur.status !== 'ouvert') return Object.keys(cur).length ? cur : null;
      const { status: _s, addedAt: _a, ...rest } = cur;
      return Object.keys(rest).length ? rest : null;
    });
    return void res.json({ ok: true });
  }
  const wanted = new Set(keys);
  const panels = (await panelsWithState()).filter((p) => wanted.has(p.key));
  const bad = panels.filter((p) => p.state !== 'pret');
  if (panels.length !== wanted.size || bad.length) {
    return void res.status(400).json({ error: `Pas prêt : ${notReadyNames(bad) || 'liste changée, actualisez'}` });
  }
  const addedAt = new Date().toISOString();
  await setPanels(keys, (cur) => ({ ...cur, status: 'ouvert', addedAt }));
  res.json({ ok: true, added: keys.length });
}));

printRoutes.post('/print/open/finish', requireAdmin, oneAtATime(async (req, res) => {
  const { lay, list } = compose(await panelsWithState());
  if (!lay) return void res.status(400).json({ error: 'Le fichier ouvert est vide.' });
  // Ce qui est imprimé doit être ce que l'admin a vu à l'écran.
  const seen = Array.isArray(req.body?.keys) ? [...req.body.keys].sort().join() : '';
  const height = Math.round(lay.height * 10) / 10;
  if (seen !== list.map((p) => p.key).sort().join() || req.body.height !== height) {
    return void res.status(409).json({ error: 'Le fichier a changé entre-temps. Vérifiez-le puis recommencez.' });
  }
  const id = `f${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const sheet = {
    id,
    name: await sheetName(),
    createdAt: new Date().toISOString(),
    status: 'en-cours',
    width: lay.width,
    height,
    items: list.map((p, k) => ({
      key: p.key,
      reference: p.reference,
      code: p.code,
      panel: `${p.panel}/${p.panels}`,
      size: p.size,
      fauxCadre: p.fauxCadre,
      place: lay.places.find((pl) => pl.i === k),
      offset: p.offset,
      image: hqFile(...p.imageName.split('_')),
      label: `${p.reference}  ${p.code} ${p.panel}/${p.panels}${p.chosen ? ` (image ${p.imageName})` : ''}  -  ${p.size.w} x ${p.size.h} cm  -  ${p.frame}${p.colour ? ` ${p.colour}` : ''}`,
    })),
  };
  sheet.area = Math.round(sheet.width * sheet.height) / 1e4;
  rendering.add(id);
  await saveSheet(sheet);
  await setPanels(sheet.items.map((i) => i.key), ({ addedAt: _a, ...cur }) => ({ ...cur, status: 'fichier', sheet: id }));
  render(sheet);
  const { items, ...info } = sheet;
  res.json({ ok: true, sheet: { ...info, count: items.length } });
}));

printRoutes.get('/print/sheets/:id/pdf', requireAdmin, async (req, res) => {
  const sheet = await readSheet(req.params.id);
  if (!sheet || !fs.existsSync(sheetPdf(sheet.id))) return void res.status(404).json({ error: 'Fichier introuvable.' });
  // Le dossier par défaut est sous .data : Express refuse les dossiers cachés sans cette option.
  res.download(sheetPdf(sheet.id), sheet.name, { dotfiles: 'allow' });
});

printRoutes.post('/print/sheets/:id/printed', requireAdmin, async (req, res) => {
  const sheet = await readSheet(req.params.id);
  if (!sheet) return void res.status(404).json({ error: 'Feuille introuvable.' });
  if (sheet.status !== 'pret') return void res.status(400).json({ error: 'Le fichier n’est pas prêt.' });
  sheet.status = 'imprime';
  sheet.printedAt = new Date().toISOString();
  await saveSheet(sheet);
  await setPanels(sheet.items.map((i) => i.key), (cur) => {
    // Toile modifiée ou retirée du fichier depuis : ce PDF ne contient pas sa nouvelle version.
    if (cur.sheet !== sheet.id) return cur;
    const { was: _w, ...rest } = cur;
    return { ...rest, status: 'imprime', printedAt: sheet.printedAt };
  });
  res.json({ ok: true });
});

printRoutes.delete('/print/sheets/:id', requireAdmin, async (req, res) => {
  const sheet = await readSheet(req.params.id);
  if (!sheet) return void res.status(404).json({ error: 'Feuille introuvable.' });
  if (sheet.status === 'en-cours') return void res.status(400).json({ error: 'Attendez la fin du fichier.' });
  if (sheet.status !== 'imprime') {
    await setPanels(sheet.items.map((i) => i.key), leaveSheet(sheet.id));
  }
  await fsp.rm(sheetPdf(sheet.id), { force: true });
  await fsp.rm(sheetJson(sheet.id), { force: true });
  res.json({ ok: true });
});

printRoutes.get('/print/hq', requireAdmin, async (req, res) => {
  const files = (await fsp.readdir(HQ_DIR)).filter((f) => HQ_NAME.test(f)).sort();
  const names = new Map((await store.products.all()).map((p) => [p.id, p.name?.fr || '']));
  const items = [];
  for (const f of files) {
    const [, code, n] = f.match(HQ_NAME);
    const info = await imageInfo(code.toUpperCase(), Number(n));
    if (info) items.push({ name: f, code: code.toUpperCase(), panel: Number(n), title: names.get(code.toUpperCase()) || '', version: Math.round(info.mtime), width: info.width, height: info.height, bytes: info.bytes });
  }
  res.json({ items });
});

printRoutes.get('/print/hq/:name/thumb', requireAdmin, async (req, res) => {
  const m = `${req.params.name}.jpg`.match(HQ_NAME);
  const info = m && await imageInfo(m[1].toUpperCase(), Number(m[2]));
  if (!info) return void res.status(404).json({ error: 'Image introuvable.' });
  res.json({ thumb: await thumb(m[1].toUpperCase(), Number(m[2]), info) });
});

/**
 * Les images arrivent du dossier de l'associé, telles quelles : JPEG, PNG, WebP
 * ou TIFF, sur disque (pas en mémoire). On garde un JPEG droit, en sRGB, assez
 * grand pour la plus grande toile possible (160 cm à 150 dpi).
 */
const UPLOAD_MB = 150;
const HQ_SIDE = 9500;
const TMP_DIR = path.join(PRINT_DIR, 'tmp');
fs.mkdirSync(TMP_DIR, { recursive: true });
const upload = multer({ dest: TMP_DIR, limits: { fileSize: UPLOAD_MB * 1024 * 1024, files: 1 } });
const FORMATS = ['jpeg', 'png', 'webp', 'tiff'];

/** Une conversion à la fois : le VPS n'a qu'un processeur. */
let converting = Promise.resolve();
const convert = (work) => {
  const run = converting.then(work);
  converting = run.catch(() => {});
  return run;
};

/**
 * Un gros fichier arrive en morceaux, dans l'ordre : nginx refuse les envois de
 * plus de 15 Mo. Le même morceau peut être renvoyé (connexion coupée) : on
 * réécrit à partir de `offset`. → le fichier complet, ou null s'il en manque.
 */
async function joinPart(f, { upload: id, offset, total }) {
  const refuse = (message) => { throw Object.assign(new Error(message), { status: 400 }); };
  const at = Number(offset);
  const size = Number(total);
  if (!/^[a-f0-9]{32}$/.test(id) || !Number.isSafeInteger(at) || at < 0 || !Number.isSafeInteger(size) || at + f.size > size) refuse('Envoi invalide.');
  if (size > UPLOAD_MB * 1024 * 1024) refuse(`Fichier trop lourd (${UPLOAD_MB} Mo au plus).`);
  const whole = path.join(TMP_DIR, `${id}.part`);
  if (at === 0) {
    await dropOldParts();
    await fsp.copyFile(f.path, whole);
  } else {
    const have = await fsp.stat(whole).then((st) => st.size, () => 0);
    if (have < at) refuse('Envoi interrompu, recommencez.');
    await fsp.truncate(whole, at);
    await fsp.appendFile(whole, await fsp.readFile(f.path));
  }
  return at + f.size === size ? whole : null;
}

/** Envois abandonnés en route (page fermée) : effacés après 6 h. */
async function dropOldParts() {
  for (const name of await fsp.readdir(TMP_DIR)) {
    const file = path.join(TMP_DIR, name);
    const st = await fsp.stat(file).catch(() => null);
    if (st && Date.now() - st.mtimeMs > 6 * 3600e3) await fsp.rm(file, { force: true }).catch(() => {});
  }
}

printRoutes.post('/print/hq', requireAdmin, (req, res) => {
  upload.single('file')(req, res, async (err) => {
    if (err) return void res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? `Fichier trop lourd (${UPLOAD_MB} Mo au plus).` : err.message });
    const f = req.file;
    let src = f?.path;
    let out = '';
    try {
      if (!f) return void res.status(400).json({ error: 'Aucun fichier reçu.' });
      const m = `${req.body?.name || f.originalname.replace(/\.[^.]+$/, '')}`.toUpperCase().match(IMAGE_NAME);
      if (!m) return void res.status(400).json({ error: 'Nom attendu : CODE_numéro, par exemple TAB-028_1 ou DUO-007_2.' });
      if (req.body.upload) {
        const whole = await joinPart(f, req.body);
        if (!whole) return void res.json({ ok: true, more: true });
        src = whole;
      }
      let meta;
      try { meta = await sharp(src, { limitInputPixels: 5e8 }).metadata(); } catch { /* refusée ci-dessous */ }
      if (!meta || !FORMATS.includes(meta.format)) return void res.status(400).json({ error: 'Image illisible. Envoyez un JPEG, PNG, WebP ou TIFF.' });
      const target = hqFile(m[1], Number(m[2]));
      out = `${src}.jpg`;
      const info = await convert(() => sharp(src, { limitInputPixels: 5e8 })
        .rotate() // photo tournée (EXIF)
        .resize(HQ_SIDE, HQ_SIDE, { fit: 'inside', withoutEnlargement: true })
        .flatten({ background: '#ffffff' })
        .toColourspace('srgb')
        .jpeg({ quality: 93, chromaSubsampling: '4:4:4' })
        .toFile(out));
      await fsp.rename(out, target);
      res.json({ ok: true, name: path.basename(target), width: info.width, height: info.height });
    } catch (e) {
      if (e.status) return void res.status(e.status).json({ error: e.message });
      console.error('[print hq]', f?.originalname, e);
      res.status(500).json({ error: 'Enregistrement impossible, réessayez.' });
    } finally {
      if (f) await fsp.rm(f.path, { force: true }).catch(() => {});
      if (src && src !== f.path) await fsp.rm(src, { force: true }).catch(() => {});
      if (out) await fsp.rm(out, { force: true }).catch(() => {});
    }
  });
});
