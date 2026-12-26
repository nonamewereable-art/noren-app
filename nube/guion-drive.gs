/**
 * NOREN · copia de los datos de tu pulsera en tu Google Drive.
 *
 * Este guion vive en TU cuenta de Google. La app le manda lo que baja de la pulsera y él lo
 * guarda en una carpeta de tu Drive:
 *   - «NOREN datos/segundos/AAAA-MM-DD.csv»: un archivo por día, un renglón por segundo.
 *   - «NOREN resumen diario» (hoja de cálculo): un renglón por día.
 *
 * Solo escribe en esa carpeta y en esa hoja. No lee ni borra nada más de tu Drive, y nunca
 * devuelve el contenido de tus archivos a quien lo llama.
 *
 * Cómo instalarlo: la guía está en nube/guia.html de la app.
 */

// ← Escribe aquí tu clave: 12 caracteres o más, que nadie más conozca. Es la misma que
//   pondrás en la app. Sin clave propia, el guion no acepta nada.
const CLAVE = 'CAMBIA-ESTA-CLAVE';

const CLAVE_DE_EJEMPLO = 'CAMBIA-ESTA-CLAVE';
const VERSION = 1;
const CARPETA = 'NOREN datos';
const LIBRO = 'NOREN resumen diario';
const MAX_CARACTERES = 20 * 1024 * 1024;      // tope de cada envío
const MAX_FILAS = 400;
const MAX_COLUMNAS = 60;

/** Lo que llama la app. Siempre responde JSON: {ok: true, …} o {ok: false, error, detalle}. */
function doPost(e) {
  let respuesta;
  try {
    const texto = e && e.postData ? e.postData.contents : '';
    if (!texto || texto.length > MAX_CARACTERES) respuesta = { ok: false, error: 'grande' };
    else respuesta = atender(JSON.parse(texto));
  } catch (error) {
    respuesta = { ok: false, error: 'fallo', detalle: String((error && error.message) || error) };
  }
  return ContentService.createTextOutput(JSON.stringify(respuesta)).setMimeType(ContentService.MimeType.JSON);
}

/** Abrir la dirección en un navegador solo dice que el guion está vivo. */
function doGet() {
  return ContentService.createTextOutput(JSON.stringify({ ok: true, guion: 'noren-copia', version: VERSION }))
    .setMimeType(ContentService.MimeType.JSON);
}

function atender(p) {
  if (CLAVE === CLAVE_DE_EJEMPLO || CLAVE.length < 12) return { ok: false, error: 'sin-clave' };
  if (!p || typeof p.clave !== 'string' || !iguales(p.clave, CLAVE)) {
    Utilities.sleep(1000);                     // frena a quien pruebe claves
    return { ok: false, error: 'clave' };
  }
  const cerrojo = LockService.getScriptLock();
  cerrojo.waitLock(30000);                     // un envío a la vez, para no crear la carpeta dos veces
  try {
    if (p.accion === 'probar') return probar();
    if (p.accion === 'archivo') return guardarArchivo(p);
    if (p.accion === 'filas') return guardarFilas(p);
    return { ok: false, error: 'accion' };
  } finally {
    cerrojo.releaseLock();
  }
}

/** Compara sin cortar en la primera diferencia. */
function iguales(a, b) {
  if (a.length > 200) return false;
  let distinto = a.length === b.length ? 0 : 1;
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) distinto |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return distinto === 0;
}

// ───────────────────────────── carpeta y hoja ─────────────────────────────

/** La carpeta de los datos. La crea la primera vez y recuerda cuál es. */
function carpeta() {
  const memoria = PropertiesService.getScriptProperties();
  const id = memoria.getProperty('carpeta');
  if (id) {
    try {
      const c = DriveApp.getFolderById(id);
      if (!c.isTrashed()) return c;
    } catch (error) { /* ya no existe: se crea otra */ }
  }
  const nueva = DriveApp.createFolder(CARPETA);
  memoria.setProperty('carpeta', nueva.getId());
  return nueva;
}

function subcarpeta(nombre) {
  const raiz = carpeta();
  const encontradas = raiz.getFoldersByName(nombre);
  return encontradas.hasNext() ? encontradas.next() : raiz.createFolder(nombre);
}

/** La hoja de cálculo del resumen. La crea la primera vez, dentro de la carpeta. */
function libro() {
  const memoria = PropertiesService.getScriptProperties();
  const id = memoria.getProperty('libro');
  if (id) {
    try {
      if (!DriveApp.getFileById(id).isTrashed()) return SpreadsheetApp.openById(id);
    } catch (error) { /* ya no existe: se crea otro */ }
  }
  const nuevo = SpreadsheetApp.create(LIBRO);
  DriveApp.getFileById(nuevo.getId()).moveTo(carpeta());
  memoria.setProperty('libro', nuevo.getId());
  return nuevo;
}

// ───────────────────────────────── acciones ────────────────────────────────

function probar() {
  return { ok: true, version: VERSION, carpeta: CARPETA, carpetaUrl: carpeta().getUrl(), libroUrl: libro().getUrl() };
}

/**
 * Guarda (o reemplaza) un archivo dentro de la carpeta. Texto en .csv y .json; los .bin
 * llegan en base64 (los registros tal como los manda la pulsera, sin decodificar).
 */
function guardarArchivo(p) {
  const nombre = String(p.nombre || '');
  const sub = String(p.subcarpeta || '');
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}\.(csv|json|bin)$/.test(nombre) || nombre.indexOf('..') >= 0) return { ok: false, error: 'nombre' };
  if (sub && !/^[A-Za-z0-9][A-Za-z0-9 _-]{0,39}$/.test(sub)) return { ok: false, error: 'nombre' };
  if (typeof p.contenido !== 'string' || !p.contenido.length) return { ok: false, error: 'vacio' };

  const destino = sub ? subcarpeta(sub) : carpeta();
  const existentes = destino.getFilesByName(nombre);
  const habia = existentes.hasNext();
  if (/\.bin$/.test(nombre)) {
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(p.contenido)) return { ok: false, error: 'vacio' };
    const datos = Utilities.newBlob(Utilities.base64Decode(p.contenido), 'application/octet-stream', nombre);
    if (habia) existentes.next().setTrashed(true);         // un binario no se puede reescribir: se cambia por el nuevo
    destino.createFile(datos);
  } else if (habia) {
    existentes.next().setContent(p.contenido);
  } else {
    destino.createFile(nombre, p.contenido, /\.csv$/.test(nombre) ? 'text/csv' : 'application/json');
  }
  return { ok: true, nombre: nombre, caracteres: p.contenido.length, nuevo: !habia };
}

/**
 * Pone renglones en una pestaña de la hoja de cálculo. La primera columna es la llave: si
 * ya hay un renglón con esa llave se reemplaza; si no, se añade al final.
 */
function guardarFilas(p) {
  const pestana = String(p.hoja || '');
  if (!/^[A-Za-z0-9][A-Za-z0-9 _-]{0,39}$/.test(pestana)) return { ok: false, error: 'nombre' };
  if (!Array.isArray(p.encabezados) || !p.encabezados.length || p.encabezados.length > MAX_COLUMNAS) return { ok: false, error: 'filas' };
  if (!Array.isArray(p.filas) || p.filas.length > MAX_FILAS) return { ok: false, error: 'filas' };

  const columnas = p.encabezados.length;
  const doc = libro();
  let hoja = doc.getSheetByName(pestana);
  if (!hoja) {
    const hojas = doc.getSheets();
    // Un libro recién creado trae una pestaña vacía: se aprovecha esa.
    hoja = hojas.length === 1 && hojas[0].getLastRow() === 0 ? hojas[0].setName(pestana) : doc.insertSheet(pestana);
  }
  hoja.getRange(1, 1, hoja.getMaxRows(), 1).setNumberFormat('@');          // la llave se queda como texto
  hoja.getRange(1, 1, 1, columnas).setValues([p.encabezados.map(celda)]).setFontWeight('bold');
  hoja.setFrozenRows(1);

  const ultima = hoja.getLastRow();
  const renglonDe = {};
  if (ultima > 1) {
    const llaves = hoja.getRange(2, 1, ultima - 1, 1).getDisplayValues();
    for (let i = 0; i < llaves.length; i++) renglonDe[llaves[i][0]] = i + 2;
  }
  let siguiente = Math.max(2, ultima + 1), nuevas = 0, cambiadas = 0;
  for (const fila of p.filas) {
    if (!Array.isArray(fila) || !fila.length) continue;
    const valores = [];
    for (let c = 0; c < columnas; c++) valores.push(celda(fila[c]));
    const llave = String(valores[0]);
    if (!llave) continue;
    let renglon = renglonDe[llave];
    if (renglon) cambiadas++; else { renglon = siguiente++; renglonDe[llave] = renglon; nuevas++; }
    hoja.getRange(renglon, 1, 1, columnas).setValues([valores]);
  }
  return { ok: true, nuevas: nuevas, cambiadas: cambiadas };
}

/** Deja pasar números y textos cortos; nada que la hoja pueda tomar por fórmula. */
function celda(v) {
  if (typeof v === 'number') return isFinite(v) ? v : '';
  if (v === null || v === undefined) return '';
  const texto = String(v).slice(0, 200);
  return /^[=+\-@]/.test(texto) ? "'" + texto : texto;
}
