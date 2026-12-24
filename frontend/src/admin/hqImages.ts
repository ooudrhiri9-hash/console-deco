import { api, ApiError } from './client';

/** Formats que le serveur sait lire (il les convertit en JPEG). */
export const HQ_ACCEPT = 'image/jpeg,image/png,image/webp,image/tiff,.tif,.tiff';

/**
 * Le nom HQ (« DUO-007_2 ») d'un fichier du dossier de l'associé, ou null.
 * Accepte TAB-028.png, tab 028.jpg, DUO-007-2.tif, DUO-007 (2).jpg et
 * DUO-007/2.jpg. Un duo ou un trio sans numéro est refusé : on ne devine pas
 * quelle toile c'est.
 */
export function hqNameOf(file: string): string | null {
  const parts = file.replace(/\\/g, '/').split('/');
  const base = (parts.pop() || '').replace(/\.[^.]+$/, '').trim();
  const text = /^[1-3]$/.test(base) ? `${(parts.pop() || '').trim()}_${base}` : base;
  const m = text.match(/^(TAB|TBR|DUO|TRI)[-_ ]?(\d{3})(?:[-_ ]+\(?([1-3])\)?|\(([1-3])\))?$/i);
  if (!m) return null;
  const family = m[1].toUpperCase();
  const n = m[3] || m[4] || (family === 'TAB' || family === 'TBR' ? '1' : '');
  return n ? `${family}-${m[2]}_${n}` : null;
}

/** nginx refuse les envois de plus de 15 Mo : au-delà de cette taille, le fichier part en morceaux. */
const PART = 8 * 1024 * 1024;
const MAX_MB = 150;

const sendPart = (name: string, blob: Blob, file: File, extra: Record<string, string> = {}) => {
  const form = new FormData();
  form.append('name', name);
  for (const [k, v] of Object.entries(extra)) form.append(k, v);
  form.append('file', blob, file.name);
  return api('/api/admin/print/hq', { method: 'POST', form });
};

/**
 * Envoie une image sous le nom de sa toile ; le fichier d'origine garde le sien.
 * `onProgress` reçoit la part déjà envoyée, de 0 à 1.
 */
export async function uploadHq(file: File, name: string, onProgress?: (part: number) => void) {
  if (file.size > MAX_MB * 1024 * 1024) throw new ApiError(`Fichier trop lourd (${MAX_MB} Mo au plus).`, 400);
  if (file.size <= PART) return void await sendPart(name, file, file);
  const upload = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
  for (let offset = 0; offset < file.size; offset += PART) {
    const blob = file.slice(offset, offset + PART);
    const last = offset + PART >= file.size;
    const send = () => sendPart(name, blob, file, { upload, offset: String(offset), total: String(file.size) });
    try {
      await send();
    } catch (e) {
      // Connexion coupée : le même morceau repart une fois. Pas le dernier, qui a pu être déjà traité.
      if (last || !(e instanceof ApiError) || e.status) throw e;
      await new Promise((r) => { window.setTimeout(r, 2000); });
      await send();
    }
    onProgress?.(Math.min(1, (offset + PART) / file.size));
  }
}
