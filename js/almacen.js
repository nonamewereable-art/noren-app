// Almacén dentro de este aparato (IndexedDB). Es el equivalente, en el teléfono, de la base
// SQLite del puente: aquí quedan el historial bajado de la pulsera y lo captado en vivo.
//
// Son datos de salud de una persona real. No salen de este aparato salvo que su dueño los
// exporte a mano.
//
// Cajones:
//   hora    un bloque por hora con un casillero por segundo (ver bloques.js)
//   hmin    el resumen por minuto de cada hora, para pintar días y calcular sin leer todo
//   crudo   las tramas tal como llegaron de la pulsera, por tramo (se conservan 14 días)
//   porIntegrar  qué tramos crudos aún no se pasaron a «hora» (si la app se cerró a medias)
//   evento  avisos de la pulsera (batería, muñeca, carga…)
//   meta    ajustes y totales

import { bloqueVacio, ponerHistorial, ponerVivo, contar, resumirHora, juntarMinutos, juntarHrv5, SEG_HORA } from './bloques.js?v=20261225-2126';

const VERSION = 1;
const DIAS_DE_CRUDO = 14;
const MIN_PARES_HRV = 30;

const pedir = (req) => new Promise((ok, mal) => { req.onsuccess = () => ok(req.result); req.onerror = () => mal(req.error); });
const terminar = (tx) => new Promise((ok, mal) => {
  tx.oncomplete = () => ok();
  tx.onerror = () => mal(tx.error);
  tx.onabort = () => mal(tx.error || new Error('No se pudo guardar'));
});

export async function abrirAlmacen(nombre = 'noren') {
  const req = indexedDB.open(nombre, VERSION);
  req.onupgradeneeded = () => {
    const db = req.result;
    db.createObjectStore('hora', { keyPath: 'h' });
    db.createObjectStore('hmin', { keyPath: 'h' });
    db.createObjectStore('evento', { keyPath: ['ts', 'id'] });
    db.createObjectStore('crudo', { keyPath: 'n', autoIncrement: true }).createIndex('t', 't');
    db.createObjectStore('porIntegrar');
    db.createObjectStore('meta');
  };
  return new Almacen(await pedir(req), nombre);
}

export function borrarAlmacen(nombre = 'noren') {
  return pedir(indexedDB.deleteDatabase(nombre));
}

const TOTALES_VACIOS = { lecturas: 0, intervalos: 0, del_historial: 0, primera: null, ultima: null, historial_hasta: null };

export class Almacen {
  constructor(db, nombre) {
    this.db = db;
    this.nombre = nombre;
    db.onversionchange = () => db.close();
  }

  tx(cajones, modo = 'readonly') {
    // «strict»: el navegador confirma solo cuando el dato ya está en el almacenamiento.
    try { return this.db.transaction(cajones, modo, modo === 'readwrite' ? { durability: 'strict' } : undefined); }
    catch { return this.db.transaction(cajones, modo); }
  }

  // ───────────────────────────── ajustes ─────────────────────────────

  async leer(clave, porDefecto = null) {
    const v = await pedir(this.tx('meta').objectStore('meta').get(clave));
    return v === undefined ? porDefecto : v;
  }

  async poner(clave, valor) {
    const tx = this.tx('meta', 'readwrite');
    tx.objectStore('meta').put(valor, clave);
    await terminar(tx);
  }

  async totales() { return { ...TOTALES_VACIOS, ...(await this.leer('totales', {})) }; }

  // ─────────────────────────── escritura ─────────────────────────────

  /**
   * Guarda un tramo tal como llegó de la pulsera. Es lo único que hay que tener a salvo
   * antes de confirmarle el tramo a la pulsera: lo demás se puede rehacer a partir de esto.
   */
  async anotarCrudo(bytes, desde, hasta) {
    const tx = this.tx(['crudo', 'porIntegrar'], 'readwrite');
    const n = await pedir(tx.objectStore('crudo').add({ t: Date.now(), desde, hasta, bytes }));
    tx.objectStore('porIntegrar').put(1, n);
    await terminar(tx);
    return n;
  }

  /** Tramos crudos que quedaron sin pasar a los bloques (la app se cerró a media bajada). */
  async crudoPendiente() {
    const tx = this.tx(['crudo', 'porIntegrar']);
    const claves = await pedir(tx.objectStore('porIntegrar').getAllKeys());
    const filas = await Promise.all(claves.map((n) => pedir(tx.objectStore('crudo').get(n))));
    return filas.filter(Boolean);
  }

  /**
   * Tramos crudos con número mayor que `n`, en orden, hasta juntar `maxBytes` (al menos uno,
   * aunque él solo pese más). Es lo que se copia a la nube sin decodificar.
   */
  crudoDespuesDe(n, maxBytes) {
    return new Promise((ok, mal) => {
      const filas = [];
      let bytes = 0;
      const req = this.tx('crudo').objectStore('crudo').openCursor(IDBKeyRange.lowerBound(n, true));
      req.onerror = () => mal(req.error);
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) { ok(filas); return; }
        const tamano = cursor.value.bytes.byteLength;
        if (filas.length && bytes + tamano > maxBytes) { ok(filas); return; }
        filas.push(cursor.value);
        bytes += tamano;
        cursor.continue();
      };
    });
  }

  /** Aplica `cambiar(bloque)` a cada hora indicada y rehace resúmenes y totales, todo en una transacción. */
  async _mezclar(porHora, aplicar, extra = null) {
    const tx = this.tx(['hora', 'hmin', 'evento', 'porIntegrar', 'meta'], 'readwrite');
    const cHora = tx.objectStore('hora'), cMin = tx.objectStore('hmin'), cMeta = tx.objectStore('meta');
    const horas = [...porHora.keys()];
    const [previos, guardados] = await Promise.all([
      Promise.all(horas.map((h) => pedir(cHora.get(h)))),
      pedir(cMeta.get('totales')),
    ]);
    const t = { ...TOTALES_VACIOS, ...(guardados || {}) };
    horas.forEach((h, i) => {
      const b = previos[i] || bloqueVacio(h);
      const antes = contar(b);
      aplicar(b, porHora.get(h));
      const despues = contar(b);
      cHora.put(b);
      cMin.put(resumirHora(b));
      t.lecturas += despues.pulso - antes.pulso;
      t.intervalos += despues.rr - antes.rr;
      t.del_historial += despues.historial - antes.historial;
      if (despues.primero != null && (t.primera == null || despues.primero * 1000 < t.primera)) t.primera = despues.primero * 1000;
      if (despues.ultimo != null && (t.ultima == null || despues.ultimo * 1000 > t.ultima)) t.ultima = despues.ultimo * 1000;
      if (despues.ultimoHistorial != null && (t.historial_hasta == null || despues.ultimoHistorial * 1000 > t.historial_hasta)) {
        t.historial_hasta = despues.ultimoHistorial * 1000;
      }
    });
    cMeta.put(t, 'totales');
    if (extra) extra(tx);
    await terminar(tx);
    return t;
  }

  /**
   * Pasa registros del historial a los bloques por hora y da por integrados los tramos
   * crudos `claves`. Si esto no llega a terminar, los tramos siguen marcados y se rehace.
   */
  integrar(registros, eventos = [], claves = []) {
    const orden = [...registros].sort((a, b) => a.reloj - b.reloj);
    const porHora = new Map();
    for (const r of orden) {
      const h = Math.floor(r.reloj / SEG_HORA);
      if (!porHora.has(h)) porHora.set(h, []);
      porHora.get(h).push(r);
    }
    return this._mezclar(porHora, ponerHistorial, (tx) => {
      for (const e of eventos) tx.objectStore('evento').put({ ts: e.reloj, id: e.id });
      for (const n of claves) tx.objectStore('porIntegrar').delete(n);
    });
  }

  /** Guarda lecturas captadas en vivo ({ts ms, bpm, rr}) donde el historial no cubre. */
  guardarVivo(lecturas) {
    const porHora = new Map();
    for (const l of lecturas) {
      const h = Math.floor(l.ts / 1000 / SEG_HORA);
      if (!porHora.has(h)) porHora.set(h, []);
      porHora.get(h).push(l);
    }
    if (!porHora.size) return this.totales();
    return this._mezclar(porHora, ponerVivo);
  }

  /** Borra el crudo de más de 14 días que ya está integrado. Devuelve cuántos tramos quitó. */
  async podarCrudo(ahora = Date.now()) {
    const limite = ahora - DIAS_DE_CRUDO * 86_400_000;
    const tx = this.tx(['crudo', 'porIntegrar'], 'readwrite');
    const [viejos, pendientes] = await Promise.all([
      pedir(tx.objectStore('crudo').index('t').getAllKeys(IDBKeyRange.upperBound(limite))),
      pedir(tx.objectStore('porIntegrar').getAllKeys()),
    ]);
    const conservar = new Set(pendientes);
    let quitados = 0;
    for (const n of viejos) if (!conservar.has(n)) { tx.objectStore('crudo').delete(n); quitados++; }
    await terminar(tx);
    return quitados;
  }

  // ───────────────────────────── lectura ─────────────────────────────

  _horas(cajon, desde, hasta) {
    const rango = IDBKeyRange.bound(Math.floor(desde / 1000 / SEG_HORA), Math.floor((hasta - 1) / 1000 / SEG_HORA));
    return pedir(this.tx(cajon).objectStore(cajon).getAll(rango));
  }

  /** Resumen por minuto entre `desde` y `hasta` (ms): arreglos con un casillero por minuto. */
  async minutos(desde, hasta) {
    return juntarMinutos(await this._horas('hmin', desde, hasta), desde, hasta);
  }

  /** Pulso agrupado, con la misma forma que entrega el puente (tramos de `pasoSeg` segundos). */
  async pulso(desde, hasta, pasoSeg = 60) {
    const paso = Math.max(1, Math.round(pasoSeg / 60));
    const m = await this.minutos(desde, hasta);
    const r = { paso_ms: paso * 60000, t: [], prom: [], min: [], max: [], n: [] };
    for (let i = 0; i < m.n; i += paso) {
      let n = 0, suma = 0, min = 255, max = 0;
      for (let k = i; k < Math.min(m.n, i + paso); k++) {
        if (!m.con[k]) continue;
        n += m.con[k]; suma += m.prom[k] * m.con[k];
        if (m.min[k] < min) min = m.min[k];
        if (m.max[k] > max) max = m.max[k];
      }
      if (!n) continue;
      r.t.push(m.t0 + i * 60000); r.prom.push(Math.round(suma / n * 10) / 10); r.min.push(min); r.max.push(max); r.n.push(n);
    }
    return r;
  }

  /** Intervalos RR en orden, con la hora (ms) del segundo en que llegó cada uno. */
  async rr(desde, hasta) {
    const t = [], ms = [];
    for (const b of await this._horas('hora', desde, hasta)) {
      const base = b.h * SEG_HORA * 1000;
      for (let i = 0; i < b.rrS.length; i++) {
        const ti = base + b.rrS[i] * 1000;
        if (ti < desde || ti >= hasta) continue;
        t.push(ti); ms.push(b.rrMs[i]);
      }
    }
    return { t, ms };
  }

  /** HRV (RMSSD) por tramos de 5 minutos con suficientes latidos seguidos. */
  async hrv5(desde, hasta) {
    return juntarHrv5(await this._horas('hmin', desde, hasta), desde, hasta, MIN_PARES_HRV);
  }

  /** Lecturas de los últimos segundos, sin agrupar (para la vista en vivo al abrir la app). */
  async recientes(desde, hasta) {
    const r = { pulso: { t: [], bpm: [] }, rr: await this.rr(desde, hasta) };
    for (const b of await this._horas('hora', desde, hasta)) {
      const base = b.h * SEG_HORA * 1000;
      for (let s = 0; s < SEG_HORA; s++) {
        const ti = base + s * 1000;
        if (!b.hay[s] || !b.bpm[s] || ti < desde || ti >= hasta) continue;
        r.pulso.t.push(ti); r.pulso.bpm.push(b.bpm[s]);
      }
    }
    return r;
  }

  /** Cuánto hay guardado en un rango. Sirve para saber si un día cambió desde su última copia. */
  async firma(desde, hasta) {
    const m = await this.minutos(desde, hasta);
    let seg = 0, his = 0;
    for (let i = 0; i < m.n; i++) { seg += m.seg[i]; his += m.his[i]; }
    return { seg, his };
  }

  /**
   * Texto CSV de un rango. `tipo`: «pulso» (un renglón por segundo), «rr» (un renglón por
   * latido) o «segundos» (un renglón por segundo con todo, intervalos incluidos: es lo que
   * se copia a la nube).
   */
  async csv(tipo, desde, hasta) {
    const iso = (ms) => new Date(ms).toISOString();
    const lineas = [];
    if (tipo === 'segundos') {
      const dos = (n) => (n < 10 ? '0' : '') + n;
      lineas.push('unix_s,hora_local,pulso_lpm,rr_ms,temp_piel_c,pasos,actividad,estado,movimiento_g,origen');
      for (const b of await this._horas('hora', desde, hasta)) {
        const base = b.h * SEG_HORA;
        const alEste = -new Date(base * 1000).getTimezoneOffset() * 60;       // segundos de diferencia con UTC
        let k = 0;
        for (let s = 0; s < SEG_HORA; s++) {
          const rr = [];
          while (k < b.rrS.length && b.rrS[k] <= s) { if (b.rrS[k] === s) rr.push(b.rrMs[k]); k++; }
          const t = base + s;
          if (!b.hay[s] || t * 1000 < desde || t * 1000 >= hasta) continue;
          const h = b.hay[s] === 1;
          const sl = (((t + alEste) % 86400) + 86400) % 86400;
          lineas.push(`${t},${dos(Math.floor(sl / 3600))}:${dos(Math.floor(sl / 60) % 60)}:${dos(sl % 60)},${b.bpm[s] || ''},${rr.join(' ')},`
            + `${h && b.temp[s] ? (b.temp[s] / 100).toFixed(2) : ''},${h ? b.pasos[s] : ''},${h ? b.act[s] : ''},${h ? b.est[s] : ''},${h ? b.mov[s].toFixed(3) : ''},${h ? 'h' : 'v'}`);
        }
      }
    } else if (tipo === 'rr') {
      lineas.push('hora_utc_ms,hora_iso,rr_ms');
      const r = await this.rr(desde, hasta);
      for (let i = 0; i < r.t.length; i++) lineas.push(`${r.t[i]},${iso(r.t[i])},${r.ms[i]}`);
    } else {
      lineas.push('hora_utc_ms,hora_iso,pulso_lpm,temp_piel_c,pasos,actividad,estado,movimiento_g,origen');
      for (const b of await this._horas('hora', desde, hasta)) {
        const base = b.h * SEG_HORA * 1000;
        for (let s = 0; s < SEG_HORA; s++) {
          const ti = base + s * 1000;
          if (!b.hay[s] || ti < desde || ti >= hasta) continue;
          const h = b.hay[s] === 1;
          lineas.push([ti, iso(ti), b.bpm[s] || '', h && b.temp[s] ? (b.temp[s] / 100).toFixed(2) : '', h ? b.pasos[s] : '',
            h ? b.act[s] : '', h ? b.est[s] : '', h ? b.mov[s].toFixed(4) : '', h ? 'historial' : 'vivo'].join(','));
        }
      }
    }
    return lineas.join('\r\n') + '\r\n';
  }

  /** Cuánto ocupa lo guardado, si el navegador lo dice. */
  async espacio() {
    try {
      const e = await navigator.storage.estimate();
      return { usado: e.usage ?? null, disponible: e.quota ?? null };
    } catch { return { usado: null, disponible: null }; }
  }

  cerrar() { this.db.close(); }
}
