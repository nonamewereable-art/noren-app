// Cálculos sobre los intervalos entre latidos (RR). Sin dependencias: se puede usar
// igual con datos del puente, de una conexión directa o de pruebas.
//
// Entrada común: dos arreglos paralelos
//   t[i]  = hora (ms) de la notificación que trajo el intervalo i
//   ms[i] = duración del intervalo i, en milisegundos
//
// La pulsera solo manda RR cuando la señal óptica es buena, así que hay huecos.
// Por eso nunca se compara un intervalo con el siguiente si entre ambos faltan latidos.

export const RR_MIN = 300;          // 200 latidos por minuto
export const RR_MAX = 2000;         // 30 latidos por minuto
const SALTO_MAXIMO = 0.25;          // un RR que cambia más de 25 % respecto a sus vecinos es un artefacto
const HUECO_MS = 1600;              // dos notificaciones seguidas llegan a ~1000 ms

/** Marca cada intervalo como bueno o no (fuera de rango, o salto brusco contra la mediana reciente). */
export function limpiar(t, ms) {
  const ok = new Array(ms.length).fill(false);
  let recientes = [];
  let rechazos = 0;
  for (let i = 0; i < ms.length; i++) {
    const v = ms[i];
    if (!(v >= RR_MIN && v <= RR_MAX)) { rechazos++; continue; }
    if (i > 0 && t[i] - t[i - 1] > 5000) { recientes = []; rechazos = 0; }   // tras un hueco largo se empieza de cero
    if (recientes.length >= 3) {
      const med = mediana(recientes);
      if (Math.abs(v - med) > SALTO_MAXIMO * med) {
        rechazos++;
        if (rechazos >= 3) { recientes = []; rechazos = 0; }                 // el pulso sí cambió: aceptar el nuevo nivel
        continue;
      }
    }
    ok[i] = true;
    rechazos = 0;
    recientes.push(v);
    if (recientes.length > 5) recientes.shift();
  }
  return ok;
}

/**
 * Variabilidad en una ventana.
 * rmssd: raíz del promedio de las diferencias al cuadrado entre latidos seguidos (ms).
 * sdnn: desviación estándar de los intervalos (ms). pares: cuántas parejas seguidas se usaron.
 */
export function variabilidad(t, ms, desde = -Infinity, hasta = Infinity) {
  const ok = limpiar(t, ms);
  let n = 0, suma = 0, suma2 = 0, pares = 0, sumaDif2 = 0, mas50 = 0;
  for (let i = 0; i < ms.length; i++) {
    if (!ok[i] || t[i] < desde || t[i] >= hasta) continue;
    n++; suma += ms[i]; suma2 += ms[i] * ms[i];
    const j = i + 1;
    if (j < ms.length && ok[j] && t[j] < hasta && t[j] - t[i] <= HUECO_MS) {
      const d = ms[j] - ms[i];
      pares++; sumaDif2 += d * d;
      if (Math.abs(d) > 50) mas50++;
    }
  }
  const media = n ? suma / n : null;
  return {
    intervalos: n,
    pares,
    media,
    pulso: media ? 60000 / media : null,
    rmssd: pares ? Math.sqrt(sumaDif2 / pares) : null,
    sdnn: n > 1 ? Math.sqrt(Math.max(0, suma2 / n - media * media)) : null,
    pnn50: pares ? (100 * mas50) / pares : null,
  };
}

/** RMSSD por tramos fijos (p. ej. 5 min). Devuelve solo los tramos con suficientes parejas. */
export function variabilidadPorTramos(t, ms, desde, hasta, tramoMs, minPares = 30) {
  const ok = limpiar(t, ms);
  const tramos = new Map();     // inicio del tramo -> {pares, sumaDif2}
  for (let i = 0; i + 1 < ms.length; i++) {
    if (!ok[i] || !ok[i + 1] || t[i] < desde || t[i + 1] >= hasta) continue;
    if (t[i + 1] - t[i] > HUECO_MS) continue;
    const inicio = Math.floor(t[i] / tramoMs) * tramoMs;
    let a = tramos.get(inicio);
    if (!a) { a = { pares: 0, sumaDif2: 0 }; tramos.set(inicio, a); }
    const d = ms[i + 1] - ms[i];
    a.pares++; a.sumaDif2 += d * d;
  }
  const x = [], y = [], pares = [];
  for (const inicio of [...tramos.keys()].sort((a, b) => a - b)) {
    const a = tramos.get(inicio);
    if (a.pares < minPares) continue;
    x.push(inicio + tramoMs / 2); y.push(Math.sqrt(a.sumaDif2 / a.pares)); pares.push(a.pares);
  }
  return { x, y, pares };
}

export function mediana(valores) {
  if (!valores.length) return null;
  const v = [...valores].sort((a, b) => a - b);
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

export function resumen(valores) {
  let n = 0, suma = 0, min = Infinity, max = -Infinity;
  for (const v of valores) {
    if (v == null || !(v > 0)) continue;
    n++; suma += v; if (v < min) min = v; if (v > max) max = v;
  }
  return n ? { n, prom: suma / n, min, max } : { n: 0, prom: null, min: null, max: null };
}
