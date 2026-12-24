/**
 * Le PDF d'une feuille d'impression, à la taille réelle (ouvert dans
 * Illustrator il mesure 152 × N cm, à imprimer à 100 %).
 *
 * Chaque image est recadrée au format du panneau (jamais déformée), réduite à
 * TARGET_DPI au plus (jamais agrandie : l'agrandissement est fait en amont,
 * dans la bibliothèque HQ), tournée si la disposition l'a tournée, puis posée.
 * Sous chaque tableau : commande, panneau, code, format, encadrement.
 */
import fs from 'node:fs/promises';
import sharp from 'sharp';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { TARGET_DPI } from './print.js';

const PT = 72 / 2.54; // points par cm

/** Partie de l'image gardée pour remplir le format w×h (cm), décalée selon offset 0..1. */
export function cropBox(imgW, imgH, w, h, offset) {
  offset = offset || {};
  const a = w / h;
  const ox = Number.isFinite(offset.x) ? offset.x : 0.5;
  const oy = Number.isFinite(offset.y) ? offset.y : 0.5;
  if (imgW / imgH > a) {
    const cw = Math.round(imgH * a);
    return { left: Math.round((imgW - cw) * ox), top: 0, width: cw, height: imgH };
  }
  const ch = Math.round(imgW / a);
  return { left: 0, top: Math.round((imgH - ch) * oy), width: imgW, height: ch };
}

/**
 * sheet = { width, height, items: [{ image, size:{w,h}, place:{x,y,w,h,rotated}, offset, label }] }
 * → Buffer du PDF.
 */
export async function buildSheetPdf(sheet) {
  const pdf = await PDFDocument.create();
  pdf.setTitle(sheet.name || 'Feuille d’impression');
  pdf.setCreator('Maison Déco');
  const page = pdf.addPage([sheet.width * PT, sheet.height * PT]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const pageH = sheet.height * PT;

  for (const it of sheet.items) {
    const meta = await sharp(it.image, { limitInputPixels: false }).metadata();
    const box = cropBox(meta.width, meta.height, it.size.w, it.size.h, it.offset);
    const outW = Math.min(box.width, Math.round((it.size.w / 2.54) * TARGET_DPI));
    const outH = Math.round((outW * box.height) / box.width);
    // Deux passes : dans une seule, sharp tourne AVANT de redimensionner, quel que
    // soit l'ordre d'écriture, et l'image tournée sortait recadrée en carré puis étirée.
    const { data, info } = await sharp(it.image, { limitInputPixels: false })
      .extract(box)
      .resize(outW, outH, { fit: 'fill' })
      .flatten({ background: '#ffffff' })
      .toColourspace('srgb')
      .raw()
      .toBuffer({ resolveWithObject: true });
    const jpg = await sharp(data, { raw: { width: info.width, height: info.height, channels: info.channels }, limitInputPixels: false })
      .rotate(it.place.rotated ? 90 : 0)
      .jpeg({ quality: 90, mozjpeg: true })
      .toBuffer();
    // Dernier garde-fou : jamais d'image étirée dans un fichier d'impression.
    const out = await sharp(jpg, { limitInputPixels: false }).metadata();
    if (Math.abs((out.width / out.height) / (it.place.w / it.place.h) - 1) > 0.01) {
      throw new Error(`Image déformée : ${it.label}`);
    }
    const img = await pdf.embedJpg(jpg);
    const { x, y, w, h } = it.place;
    page.drawImage(img, { x: x * PT, y: pageH - (y + h) * PT, width: w * PT, height: h * PT });
    page.drawText(winAnsi(it.label), {
      x: (x + 0.4) * PT, y: pageH - (y + h + 1.1) * PT, size: 20, font, color: rgb(0.15, 0.15, 0.15),
    });
    it.dpi = Math.round((outW / it.size.w) * 2.54);
  }
  return Buffer.from(await pdf.save());
}

/** Helvetica standard = WinAnsi : on remplace ce qu'elle ne sait pas écrire. */
const winAnsi = (s) => String(s)
  .replace(/[’‘]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-')
  .replace(/[^\x20-\x7E\u00A0-\u00FF]/g, '');

export const writeFile = (file, data) => fs.writeFile(file, data);
