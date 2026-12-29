// Cómo se guardan los datos en el teléfono: un «bloque» por cada hora del reloj (UTC), con
// un casillero por segundo. Un día completo son 24 bloques y cerca de 1.4 MB.
//
// Aquí no hay base de datos: solo las funciones que llenan un bloque y lo resumen por
// minuto, para poder probarlas sin navegador (pruebas/probar-bloques.mjs).

import { variabilidadPorTramos } from './metricas.js?v=20261228-1706';

export const SEG_HORA = 3600;
export const SIN_DATO = 0, DE_HISTORIAL = 1, EN_VIVO = 2;
export const TRAMO_HRV_S = 300;            // el HRV se resume en tramos de 5 minutos
const TRAMOS_HORA = SEG_HORA / TRAMO_HRV_S;

export function bloqueVacio(h) {
  return {
    h,                                     // hora: segundos Unix / 3600
    hay: new Uint8Array(SEG_HORA),         // de dónde salió cada segundo (SIN_DATO, DE_HISTORIAL, EN_VIVO)
    bpm: new Uint8Array(SEG_HORA),         // 0 = sin lectura
    temp: new Uint16Array(SEG_HORA),       // °C × 100; 0 = sin lectura
    mov: new Float32Array(SEG_HORA),       // aceleración dinámica, g
    pasos: new Uint16Array(SEG_HORA),      // contador de la pulsera
    act: new Uint8Array(SEG_HORA),         // 0 quieto, 1 caminar, 2 correr, 255 nada
    est: new Uint8Array(SEG_HORA),         // 0 despierto, 1 quieto, 2 dormido, 3 despierto en la noche
    rrS: new Uint16Array(0),               // segundo (dentro de la hora) de cada intervalo RR
    rrMs: new Uint16Array(0),              // duración de cada intervalo, ms
  };
}

/** Junta los RR que se conservan con los nuevos, en orden de tiempo. `nuevos` = [s, ms, s, ms…]. */
function mezclarRR(b, quitar, nuevos) {
  const s = [], ms = [];
  let j = 0;
  for (let i = 0; i < b.rrS.length; i++) {
    const si = b.rrS[i];
    if (quitar && quitar[si]) continue;
    while (j < nuevos.length && nuevos[j] < si) { s.push(nuevos[j]); ms.push(nuevos[j + 1]); j += 2; }
    s.push(si); ms.push(b.rrMs[i]);
  }
  for (; j < nuevos.length; j += 2) { s.push(nuevos[j]); ms.push(nuevos[j + 1]); }
  b.rrS = Uint16Array.from(s);
  b.rrMs = Uint16Array.from(ms);
}

/**
 * Pone en el bloque registros bajados del historial de la pulsera (ver whoop5.leerRegistro),
 * ya ordenados por hora. El historial manda: reemplaza lo que hubiera en esos segundos,
 * venga de donde venga, así nada se cuenta dos veces.
 */
export function ponerHistorial(b, registros) {
  const base = b.h * SEG_HORA;
  const tocados = new Uint8Array(SEG_HORA);
  const nuevos = [];
  for (const r of registros) {
    const s = r.reloj - base;
    if (s < 0 || s >= SEG_HORA) continue;
    if (tocados[s]) while (nuevos.length && nuevos[nuevos.length - 2] === s) nuevos.length -= 2;   // segundo repetido: vale el último
    tocados[s] = 1;
    b.hay[s] = DE_HISTORIAL;
    b.bpm[s] = r.pulso;
    b.temp[s] = r.tempPiel == null ? 0 : Math.round(r.tempPiel * 100);
    b.mov[s] = r.movimiento;
    b.pasos[s] = r.pasos;
    b.act[s] = r.actividad;
    b.est[s] = r.estado;
    for (const ms of r.rr) nuevos.push(s, ms);
  }
  mezclarRR(b, tocados, nuevos);
}

/**
 * Pone lecturas captadas en vivo ({ts en ms, bpm, rr}) en los segundos que el historial
 * todavía no cubre. Sirven mientras llega el historial, o si la pulsera deja de entregarlo.
 */
export function ponerVivo(b, lecturas) {
  const base = b.h * SEG_HORA;
  const nuevos = [];
  for (const l of lecturas) {
    const s = Math.floor(l.ts / 1000) - base;
    if (s < 0 || s >= SEG_HORA || b.hay[s] === DE_HISTORIAL) continue;
    b.hay[s] = EN_VIVO;
    b.bpm[s] = l.bpm;
    for (const ms of l.rr || []) nuevos.push(s, ms);
  }
  mezclarRR(b, null, nuevos);
}

/** Cuentas del bloque, para llevar los totales sin recorrer toda la base. */
export function contar(b) {
  let pulso = 0, historial = 0, primero = -1, ultimo = -1, ultimoHistorial = -1;
  for (let s = 0; s < SEG_HORA; s++) {
    if (!b.hay[s]) continue;
    if (b.bpm[s]) { pulso++; if (primero < 0) primero = s; ultimo = s; }
    if (b.hay[s] === DE_HISTORIAL) { historial++; ultimoHistorial = s; }
  }
  const base = b.h * SEG_HORA;
  return {
    pulso, historial, rr: b.rrS.length,
    primero: primero < 0 ? null : base + primero,
    ultimo: ultimo < 0 ? null : base + ultimo,
    ultimoHistorial: ultimoHistorial < 0 ? null : base + ultimoHistorial,
  };
}

/** Resumen por minuto de un bloque (60 casilleros) y HRV por tramos de 5 minutos (12). */
export function resumirHora(b) {
  const r = {
    h: b.h,
    seg: new Uint8Array(60),       // segundos con algún dato
    his: new Uint8Array(60),       // segundos que vienen del historial de la pulsera
    con: new Uint8Array(60),       // segundos con pulso
    prom: new Float32Array(60),    // pulso promedio
    min: new Uint8Array(60),
    max: new Uint8Array(60),
    temp: new Float32Array(60),    // temperatura de piel promedio, °C; 0 = sin lectura
    mov: new Float32Array(60),     // movimiento promedio, g
    pasosFin: new Uint16Array(60), // contador de pasos al final del minuto
    dorm: new Uint8Array(60),      // segundos que la pulsera marcó como dormido
    quieto: new Uint8Array(60),
    lev: new Uint8Array(60),
    camina: new Uint8Array(60),
    corre: new Uint8Array(60),
    rmssd: new Float32Array(TRAMOS_HORA),
    pares: new Uint16Array(TRAMOS_HORA),
  };
  for (let m = 0; m < 60; m++) {
    let seg = 0, his = 0, con = 0, suma = 0, min = 255, max = 0, nTemp = 0, sTemp = 0, sMov = 0;
    for (let s = m * 60; s < m * 60 + 60; s++) {
      const origen = b.hay[s];
      if (!origen) continue;
      seg++;
      const v = b.bpm[s];
      if (v) { con++; suma += v; if (v < min) min = v; if (v > max) max = v; }
      if (origen !== DE_HISTORIAL) continue;
      his++;
      if (b.temp[s]) { nTemp++; sTemp += b.temp[s]; }
      sMov += b.mov[s];
      r.pasosFin[m] = b.pasos[s];
      if (b.est[s] === 2) r.dorm[m]++; else if (b.est[s] === 1) r.quieto[m]++; else if (b.est[s] === 3) r.lev[m]++;
      if (b.act[s] === 1) r.camina[m]++; else if (b.act[s] === 2) r.corre[m]++;
    }
    r.seg[m] = seg; r.his[m] = his; r.con[m] = con;
    if (con) { r.prom[m] = suma / con; r.min[m] = min; r.max[m] = max; }
    if (nTemp) r.temp[m] = sTemp / nTemp / 100;
    if (his) r.mov[m] = sMov / his;
  }
  if (b.rrS.length > 1) {
    const base = b.h * SEG_HORA * 1000;
    const t = Array.from(b.rrS, (s) => base + s * 1000);
    const v = variabilidadPorTramos(t, b.rrMs, base, base + SEG_HORA * 1000, TRAMO_HRV_S * 1000, 1);
    for (let i = 0; i < v.x.length; i++) {
      const k = Math.floor((v.x[i] - base) / (TRAMO_HRV_S * 1000));
      r.rmssd[k] = v.y[i]; r.pares[k] = v.pares[i];
    }
  }
  return r;
}

export const CAMPOS_MINUTO = ['seg', 'his', 'con', 'prom', 'min', 'max', 'temp', 'mov', 'pasosFin', 'dorm', 'quieto', 'lev', 'camina', 'corre'];

/** Junta resúmenes de varias horas en arreglos con un casillero por minuto entre `desde` y `hasta` (ms). */
export function juntarMinutos(filas, desde, hasta) {
  const m0 = Math.floor(desde / 60000);
  const n = Math.max(0, Math.ceil(hasta / 60000) - m0);
  const r = {
    t0: m0 * 60000, n,
    seg: new Uint8Array(n), his: new Uint8Array(n), con: new Uint8Array(n),
    prom: new Float32Array(n), min: new Uint8Array(n), max: new Uint8Array(n),
    temp: new Float32Array(n), mov: new Float32Array(n), pasosFin: new Uint16Array(n),
    dorm: new Uint8Array(n), quieto: new Uint8Array(n), lev: new Uint8Array(n),
    camina: new Uint8Array(n), corre: new Uint8Array(n),
  };
  for (const fila of filas) {
    const base = fila.h * 60 - m0;                      // casillero del primer minuto de esa hora
    const a = Math.max(0, -base), b = Math.min(60, n - base);
    for (const k of CAMPOS_MINUTO) for (let m = a; m < b; m++) r[k][base + m] = fila[k][m];
  }
  return r;
}

/** HRV (RMSSD) de los tramos de 5 minutos con al menos `minPares` parejas de latidos seguidos. */
export function juntarHrv5(filas, desde, hasta, minPares = 30) {
  const x = [], y = [], pares = [];
  const tramo = TRAMO_HRV_S * 1000;
  for (const fila of filas) {
    for (let k = 0; k < fila.rmssd.length; k++) {
      const inicio = fila.h * SEG_HORA * 1000 + k * tramo;
      if (fila.pares[k] < minPares || inicio < desde || inicio >= hasta) continue;
      x.push(inicio + tramo / 2); y.push(fila.rmssd[k]); pares.push(fila.pares[k]);
    }
  }
  return { x, y, pares };
}
