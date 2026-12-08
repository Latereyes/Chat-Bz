import config from './config.js';

/**
 * Foto e video di Dreamz: per ora SPENTI. Dreamz non usa la GPU per creare contenuti (scelta di Andrea,
 * 2026-12-08). Qui c'è solo l'aggancio: l'interfaccia mostra i pulsanti «Foto» e «Video» disattivati e le
 * rotte rispondono 503 con il perché.
 *
 * Per accenderli: mettere config.media.enabled a true e scrivere qui requestPhoto/requestVideo, passando per
 * src/photo.js di ChatBz (unico punto per le foto dei personaggi) e per l'arbitro della GPU.
 */
export const REASON = 'Foto e video sono spenti per ora: Dreamz non usa la GPU per creare contenuti.';

export function status() {
  return { photo: config.media.enabled, video: config.media.enabled, reason: config.media.enabled ? '' : REASON };
}

const disabled = () => Object.assign(new Error(REASON), { status: 503, code: 'media_disabled' });

/** Foto del personaggio nella scena della storia (non ancora disponibile). */
export async function requestPhoto(/* { story, character, hint } */) {
  throw disabled();
}

/** Video dall'ultima foto della storia (non ancora disponibile). */
export async function requestVideo(/* { story, character, hint } */) {
  throw disabled();
}

/** Copertina generata per uno scenario (non ancora disponibile: si usa il gradiente con l'emoji). */
export async function scenarioCover(/* scenario */) {
  throw disabled();
}
