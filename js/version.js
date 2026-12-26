// Versión de la app y cómo traer la más reciente.
//
// La app se descarga de internet cada vez que se abre, pero el navegador puede guardar unos
// minutos (o más) copias viejas de sus archivos. Para que eso no deje la app a medias, al
// publicar se le pone a cada archivo un «sello» en su dirección (…/app.js?v=20261225-2130):
// una versión nueva tiene direcciones nuevas y el navegador no puede usar copias viejas.
// El sello de la versión publicada está en version.json, que siempre se pide sin copia.

/** El sello con que se cargó este código («desarrollo» si se sirve sin publicar). */
export function versionEnUso(direccionDelModulo) {
  try { return new URL(direccionDelModulo).searchParams.get('v') || 'desarrollo'; } catch { return 'desarrollo'; }
}

/** El sello de la versión publicada ahora mismo. Lanza si no se puede saber. */
export async function versionPublicada(pedir = (...a) => fetch(...a), base = document.baseURI) {
  const r = await pedir(new URL(`version.json?t=${Date.now()}`, base).href, { cache: 'no-store' });
  if (!r.ok) throw new Error(`el sitio respondió ${r.status}`);
  const version = (await r.json()).version;
  if (typeof version !== 'string' || !/^[\w.-]{1,40}$/.test(version)) throw new Error('respuesta inesperada');
  return version;
}

/** La dirección de esta misma página, pero pidiendo esa versión: al ser nueva, se baja de internet. */
export function direccionActualizada(actual, version) {
  const u = new URL(actual);
  u.searchParams.set('v', version);
  return u.href;
}

/** El sello (AAAAMMDD-HHMM) dicho como fecha; cualquier otra cosa se deja igual. */
export function textoDeVersion(version) {
  const m = /^(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)$/.exec(version);
  if (!m) return version === 'desarrollo' ? 'En desarrollo (sin publicar)' : version;
  const meses = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  return `${Number(m[3])} ${meses[Number(m[2]) - 1] || m[2]} ${m[1]}, ${m[4]}:${m[5]}`;
}
