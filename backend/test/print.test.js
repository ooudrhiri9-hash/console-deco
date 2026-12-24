import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.PRINT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'print-test-'));
const { SHEET, extraLength, fillSheet, imageOf, layout, lotsOf, panelsOfOrders, printSize, tooWide } = await import('../src/lib/print.js');
const { cropBox } = await import('../src/lib/printPdf.js');

const order = (status, items) => ({ reference: 'CMD-AAAAAA', status, createdAt: '2026-12-18T10:00:00Z', items });
const duo = {
  id: 'DUO-007', qty: 2, name: { fr: 'Duo' },
  options: [{ id: 'dimensions', valueId: '2x60x100', label: { fr: '2 x 60 x 100' } }, { id: 'encadrement', valueId: 'faux-cadre' }],
};

test('un duo en 2 exemplaires donne 4 panneaux, le papier peint aucun', () => {
  const list = panelsOfOrders([order('confirmee', [duo, { id: 'PAP-001', qty: 1 }])]);
  assert.equal(list.length, 4);
  assert.equal(new Set(list.map((p) => p.key)).size, 4);
  assert.deepEqual([list[0].width, list[0].height], [60, 100]);
});

test('une commande pas encore confirmée ne s’imprime pas', () => {
  assert.equal(panelsOfOrders([order('nouvelle', [duo])]).length, 0);
});

test('faux cadre +7 cm, caisse exacte, sens de l’image', () => {
  assert.deepEqual(printSize({ width: 60, height: 100, fauxCadre: true }, 1000, 1600), { w: 67, h: 107 });
  assert.deepEqual(printSize({ width: 80, height: 120, fauxCadre: false }, 3600, 2272), { w: 120, h: 80 });
});

function check(sizes, lay) {
  assert.equal(lay.places.length, sizes.length);
  for (const [k, a] of lay.places.entries()) {
    assert.ok(a.x >= SHEET.margin - 1e-6 && a.x + a.w <= SHEET.width - SHEET.margin + 1e-6);
    assert.ok(a.y >= SHEET.margin - 1e-6 && a.y + a.h <= lay.height - SHEET.margin + 1e-6);
    for (const b of lay.places.slice(k + 1)) {
      const g = SHEET.gap - 1e-6;
      assert.ok(a.x + a.w + g <= b.x || b.x + b.w + g <= a.x || a.y + a.h + g <= b.y || b.y + b.h + g <= a.y, 'écart de 7 cm');
    }
  }
}

test('la feuille du 19-12 : 152 x 476, marges et écarts respectés', () => {
  const sizes = [[80, 120], [80, 120], [67, 107], [67, 107], [100, 100], [57, 82], [57, 82]].map(([w, h]) => ({ w, h }));
  const lay = layout(sizes);
  check(sizes, lay);
  assert.equal(Math.round(lay.height), 476);
});

const pan = (ref, w, h, n = 1) => ({ key: `CMD-${ref}:0:1:${n}`, size: { w, h } });
const sizesOf = (list) => list.map((p) => p.size);

test('fichier ouvert : ce qui dépasse 499 cm attend le suivant, un duo n’est jamais séparé', () => {
  const lots = Array.from({ length: 6 }, (_, i) => [pan(`A${i}`, 100, 140, 1), pan(`A${i}`, 100, 140, 2)]);
  const { lay, list, later } = fillSheet(lots);
  check(sizesOf(list), lay);
  assert.ok(lay.height <= SHEET.maxHeight + 1e-6);
  assert.equal(list.length + later.length, 12);
  assert.ok(list.length && later.length);
  for (const lot of lotsOf(list)) assert.equal(lot.length, 2);
});

test('le fichier du 21-12 : un duo 50 x 75 rentre dans le vide, sans toile en plus', () => {
  const { lay, list } = fillSheet([[pan('Y1', 157, 87)], [pan('Y2', 87, 127)], [pan('F1', 67, 107)]]);
  assert.equal(Math.round(lay.height), 333);
  const duo50 = [pan('N1', 50, 75, 1), pan('N1', 50, 75, 2)];
  assert.equal(extraLength(lay, list, duo50), 0);
  const more = fillSheet([[pan('Y1', 157, 87)], [pan('Y2', 87, 127)], [pan('F1', 67, 107)], duo50]);
  check(sizesOf(more.list), more.lay);
  assert.equal(Math.round(more.lay.height), 333);
  assert.ok(extraLength(lay, list, [pan('N2', 120, 144)]) > 0);
  assert.equal(extraLength(lay, list, [pan('N3', 140, 300)]), null);
  assert.equal(extraLength(null, [], duo50) > 0, true);
});

test('une petite commande passe même si une plus grande attend', () => {
  const { list, later } = fillSheet([[pan('B1', 140, 300)], [pan('B2', 140, 300)], [pan('B3', 60, 100)]]);
  assert.deepEqual(list.map((p) => p.key), ['CMD-B1:0:1:1', 'CMD-B3:0:1:1']);
  assert.deepEqual(later.map((p) => p.key), ['CMD-B2:0:1:1']);
  assert.ok(tooWide({ w: 150, h: 160 }) && !tooWide({ w: 144, h: 300 }));
});

test('le recadrage garde les proportions et reste dans l’image', () => {
  for (const offset of [null, { x: 0, y: 0 }, { x: 1, y: 1 }]) {
    const b = cropBox(4000, 6000, 80, 100, offset);
    assert.ok(Math.abs(b.width / b.height - 0.8) < 0.001);
    assert.ok(b.top >= 0 && b.top + b.height <= 6000);
  }
});

test('la taille sur mesure de la commande remplace le format, pour chaque toile', () => {
  const item = (id, width, height) => ({ id, qty: 1, options: [
    { id: 'encadrement', valueId: 'caisse-americaine' },
    { id: 'sur-mesure', valueId: `${width}x${height}`, label: { fr: `${width} × ${height} cm` }, custom: { width, height } }] });
  const list = panelsOfOrders([order('expediee', [item('TAB-097', 100, 100), item('DUO-007', 100, 180)])]);
  assert.deepEqual(list.map((p) => [p.code, p.width, p.height]), [['TAB-097', 100, 100], ['DUO-007', 100, 180], ['DUO-007', 100, 180]]);
  assert.equal(list[0].sizeLabel, '100 × 100 cm');
});

test('l’image choisie remplace celle du tableau, sans toucher au format', () => {
  const o = order('confirmee', [duo]);
  o.print = { 'CMD-AAAAAA:0:1:2': { image: 'TAB-026_1', imageFor: 'DUO-007' }, 'CMD-AAAAAA:0:1:1': { image: 'TAB-026_1', imageFor: 'DUO-001' } };
  const [a, b] = panelsOfOrders([o]);
  assert.deepEqual(imageOf(b), { code: 'TAB-026', n: 1, chosen: true });
  assert.deepEqual(imageOf(a), { code: 'DUO-007', n: 1, chosen: false });
  assert.deepEqual([b.width, b.height], [60, 100]);
});

test('un tableau tourné de 90° garde toute son image, sans déformation', async () => {
  const { default: sharp } = await import('sharp');
  const { PDFDocument, PDFName, PDFRawStream } = await import('pdf-lib');
  const { buildSheetPdf } = await import('../src/lib/printPdf.js');
  // Quatre bandes verticales : rouge, vert, bleu, blanc, de gauche à droite.
  const W = 600; const H = 300;
  const colours = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 255]];
  const raw = Buffer.alloc(W * H * 3);
  for (let y = 0; y < H; y += 1) for (let x = 0; x < W; x += 1) raw.set(colours[Math.floor(x / 150)], (y * W + x) * 3);
  const file = path.join(process.env.PRINT_DIR, 'bandes.jpg');
  await sharp(raw, { raw: { width: W, height: H, channels: 3 } }).jpeg({ quality: 100 }).toFile(file);
  for (const rotated of [false, true]) {
    const place = rotated ? { x: 4, y: 4, w: 50, h: 100, rotated } : { x: 4, y: 4, w: 100, h: 50, rotated };
    const pdf = await PDFDocument.load(await buildSheetPdf({ width: 152, height: 120, items: [{ image: file, size: { w: 100, h: 50 }, place, label: 'x' }] }));
    const img = pdf.context.enumerateIndirectObjects().map(([, o]) => o)
      .find((o) => o instanceof PDFRawStream && o.dict.get(PDFName.of('Subtype')) === PDFName.of('Image'));
    const { data, info } = await sharp(Buffer.from(img.contents)).raw().toBuffer({ resolveWithObject: true });
    assert.deepEqual([info.width, info.height], rotated ? [H, W] : [W, H]);
    colours.forEach((c, k) => {
      const along = 75 + k * 150;
      const [x, y] = rotated ? [150, along] : [along, 150];
      const at = (y * info.width + x) * 3;
      c.forEach((v, j) => assert.ok(Math.abs(data[at + j] - v) < 30, `bande ${k + 1}, tourné=${rotated}`));
    });
  }
});

test('tableau carré (TBR) : une toile ; une console ne s’imprime pas', () => {
  const list = panelsOfOrders([order('confirmee', [
    { id: 'TBR-001', qty: 1, options: [{ id: 'dimensions', valueId: '80x80' }, { id: 'encadrement', valueId: 'caisse-americaine' }] },
    { id: 'CNS-001', qty: 1, options: [{ id: 'dimensions', valueId: '140-cm' }] },
    { id: 'TBS-001', qty: 1 },
  ])]);
  assert.deepEqual(list.map((p) => [p.code, p.width, p.height]), [['TBR-001', 80, 80]]);
});

test('commande modifiée par le client : l’état d’impression de l’ancienne toile ne vaut plus', () => {
  const item = (id, size) => ({ id, qty: 1, options: [{ id: 'dimensions', valueId: size }, { id: 'encadrement', valueId: 'faux-cadre' }] });
  const o = order('confirmee', [item('TAB-001', '60x100')]);
  const key = 'CMD-AAAAAA:0:1:1';
  const { sig } = panelsOfOrders([o])[0];
  o.print = { [key]: { status: 'imprime', sig } };
  assert.equal(panelsOfOrders([o])[0].print.status, 'imprime');
  for (const changed of [item('TAB-002', '60x100'), item('TAB-001', '80x120')]) {
    assert.equal(panelsOfOrders([{ ...o, items: [changed] }])[0].print, null);
  }
});
