import { api } from './client';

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

/** Envoie une image sous le nom de sa toile ; le fichier d'origine garde le sien. */
export function uploadHq(file: File, name: string) {
  const form = new FormData();
  form.append('name', name);
  form.append('file', file);
  return api('/api/admin/print/hq', { method: 'POST', form });
}
