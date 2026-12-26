// Google de mentira para probar nube/guion-drive.gs sin tocar ninguna cuenta: un Drive, una
// hoja de cálculo y los demás servicios de Apps Script que usa el guion, todo en memoria.
// El guion que corre es el archivo real, sin cambios (salvo la clave de prueba).

import { readFileSync } from 'node:fs';
import vm from 'node:vm';

let consecutivo = 0;
const nuevoId = (prefijo) => `${prefijo}-${++consecutivo}`;
const iterador = (lista) => { let i = 0; return { hasNext: () => i < lista.length, next: () => lista[i++] }; };

class Archivo {
  constructor(nombre, contenido, tipo, carpeta) { Object.assign(this, { id: nuevoId('archivo'), nombre, contenido, tipo, carpeta, enPapelera: false }); }
  getId() { return this.id; }
  getName() { return this.nombre; }
  isTrashed() { return this.enPapelera; }
  setTrashed(si) { this.enPapelera = si; return this; }
  setContent(texto) { this.contenido = texto; return this; }
  moveTo(destino) {
    this.carpeta.archivos = this.carpeta.archivos.filter((a) => a !== this);
    destino.archivos.push(this);
    this.carpeta = destino;
    return this;
  }
}

class Carpeta {
  constructor(nombre) { Object.assign(this, { id: nuevoId('carpeta'), nombre, archivos: [], carpetas: [], enPapelera: false }); }
  getId() { return this.id; }
  getName() { return this.nombre; }
  getUrl() { return `https://drive.example/carpetas/${this.id}`; }
  isTrashed() { return this.enPapelera; }
  getFoldersByName(nombre) { return iterador(this.carpetas.filter((c) => c.nombre === nombre && !c.enPapelera)); }
  getFilesByName(nombre) { return iterador(this.archivos.filter((a) => a.nombre === nombre && !a.enPapelera)); }
  createFolder(nombre) { const c = new Carpeta(nombre); this.carpetas.push(c); return c; }
  /** Como en Apps Script: (nombre, texto, tipo) o un solo «blob» con sus bytes. */
  createFile(nombre, contenido, tipo) {
    const a = typeof nombre === 'object' ? new Archivo(nombre.nombre, nombre.bytes, nombre.tipo, this) : new Archivo(nombre, contenido, tipo, this);
    this.archivos.push(a);
    return a;
  }
}

class Rango {
  constructor(hoja, fila, columna, filas, columnas) { Object.assign(this, { hoja, fila, columna, filas, columnas }); }
  setValues(valores) {
    if (valores.length !== this.filas || valores.some((v) => v.length !== this.columnas)) throw new Error('El tamaño de los valores no coincide con el del rango');
    valores.forEach((renglon, i) => {
      const destino = (this.hoja.celdas[this.fila - 1 + i] ||= []);
      // Como la hoja de verdad: un apóstrofo al inicio marca texto y no se muestra, y un
      // texto que empieza con «=» se toma por fórmula.
      renglon.forEach((v, j) => {
        destino[this.columna - 1 + j] = typeof v !== 'string' ? v : v.startsWith("'") ? v.slice(1) : v.startsWith('=') ? '#FÓRMULA' : v;
      });
    });
    return this;
  }
  getDisplayValues() {
    const r = [];
    for (let i = 0; i < this.filas; i++) {
      const renglon = [];
      for (let j = 0; j < this.columnas; j++) { const v = (this.hoja.celdas[this.fila - 1 + i] || [])[this.columna - 1 + j]; renglon.push(v == null ? '' : String(v)); }
      r.push(renglon);
    }
    return r;
  }
  setNumberFormat() { return this; }
  setFontWeight() { return this; }
}

class Hoja {
  constructor(nombre) { Object.assign(this, { nombre, celdas: [], fijas: 0 }); }
  getName() { return this.nombre; }
  setName(nombre) { this.nombre = nombre; return this; }
  getMaxRows() { return 1000; }
  getLastRow() {
    for (let i = this.celdas.length - 1; i >= 0; i--) if ((this.celdas[i] || []).some((v) => v !== '' && v != null)) return i + 1;
    return 0;
  }
  getRange(fila, columna, filas = 1, columnas = 1) { return new Rango(this, fila, columna, filas, columnas); }
  setFrozenRows(n) { this.fijas = n; return this; }
}

class Libro {
  constructor(nombre) { Object.assign(this, { id: nuevoId('libro'), nombre, hojas: [new Hoja('Hoja 1')] }); }
  getId() { return this.id; }
  getUrl() { return `https://hojas.example/${this.id}`; }
  getSheets() { return this.hojas; }
  getSheetByName(nombre) { return this.hojas.find((h) => h.nombre === nombre) || null; }
  insertSheet(nombre) { const h = new Hoja(nombre); this.hojas.push(h); return h; }
}

/**
 * Carga el guion real con servicios simulados. `clave`: la que se pone en lugar de la de
 * ejemplo (sin ella, el guion queda como recién copiado).
 */
export function cargarGuion({ clave = null } = {}) {
  const raiz = new Carpeta('Mi unidad');
  const libros = new Map();
  const memoria = new Map();
  const cuenta = { esperas: 0, cerrojos: 0 };

  const todasLasCarpetas = (c = raiz) => [c, ...c.carpetas.flatMap((x) => todasLasCarpetas(x))];
  const todosLosArchivos = () => todasLasCarpetas().flatMap((c) => c.archivos);

  const servicios = {
    DriveApp: {
      createFolder: (nombre) => raiz.createFolder(nombre),
      getFolderById: (id) => { const c = todasLasCarpetas().find((x) => x.id === id); if (!c) throw new Error('No existe la carpeta'); return c; },
      getFileById: (id) => { const a = todosLosArchivos().find((x) => x.id === id); if (!a) throw new Error('No existe el archivo'); return a; },
    },
    SpreadsheetApp: {
      create: (nombre) => {
        const libro = new Libro(nombre);
        libros.set(libro.id, libro);
        const archivo = raiz.createFile(nombre, '', 'application/vnd.google-apps.spreadsheet');
        archivo.id = libro.id;
        return libro;
      },
      openById: (id) => { const l = libros.get(id); if (!l) throw new Error('No existe la hoja'); return l; },
    },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (memoria.has(k) ? memoria.get(k) : null), setProperty: (k, v) => { memoria.set(k, String(v)); } }) },
    LockService: { getScriptLock: () => ({ waitLock: () => { cuenta.cerrojos++; }, releaseLock: () => {} }) },
    ContentService: {
      MimeType: { JSON: 'application/json' },
      createTextOutput: (texto) => ({ texto, tipo: null, setMimeType(t) { this.tipo = t; return this; }, getContent() { return this.texto; } }),
    },
    Utilities: {
      sleep: () => { cuenta.esperas++; },
      base64Decode: (texto) => [...Buffer.from(texto, 'base64')],
      newBlob: (bytes, tipo, nombre) => ({ bytes, tipo, nombre }),
    },
  };

  let codigo = readFileSync(new URL('../nube/guion-drive.gs', import.meta.url), 'utf8');
  const lineaClave = "const CLAVE = 'CAMBIA-ESTA-CLAVE';";
  if (!codigo.includes(lineaClave)) throw new Error('El guion ya no tiene la línea de la clave de ejemplo');
  if (clave != null) codigo = codigo.replace(lineaClave, `const CLAVE = ${JSON.stringify(clave)};`);
  const contexto = vm.createContext({ ...servicios });
  vm.runInContext(`${codigo}\n;globalThis.__guion = { doPost, doGet };`, contexto, { filename: 'guion-drive.gs' });

  const llamar = (cuerpo) => JSON.parse(contexto.__guion.doPost({ postData: { contents: typeof cuerpo === 'string' ? cuerpo : JSON.stringify(cuerpo) } }).getContent());
  return {
    llamar,
    recibir: (texto) => contexto.__guion.doPost({ postData: { contents: texto } }).getContent(),
    abrir: () => JSON.parse(contexto.__guion.doGet().getContent()),
    raiz, libros, cuenta,
    /** Fotografía de lo que hay en el Drive simulado, para revisar desde una prueba. */
    estado() {
      const ver = (c, ruta) => [
        ...c.archivos.filter((a) => !libros.has(a.id) && !a.enPapelera).map((a) => (typeof a.contenido === 'string'
          ? { ruta: `${ruta}${a.nombre}`, caracteres: a.contenido.length, renglones: a.contenido.split('\n').filter(Boolean).length, inicio: a.contenido.slice(0, 200) }
          : { ruta: `${ruta}${a.nombre}`, bytes: a.contenido.length, inicio: a.contenido.slice(0, 8) })),
        ...c.carpetas.flatMap((x) => ver(x, `${ruta}${x.nombre}/`)),
      ];
      return {
        archivos: ver(raiz, ''),
        carpetas: todasLasCarpetas().slice(1).map((c) => c.nombre),
        libros: [...libros.values()].map((l) => ({
          nombre: l.nombre,
          dentroDe: todasLasCarpetas().find((c) => c.archivos.some((a) => a.id === l.id))?.nombre ?? null,
          hojas: l.hojas.map((h) => ({ nombre: h.nombre, fijas: h.fijas, celdas: h.celdas })),
        })),
      };
    },
  };
}
