// Resumen de una captura de la señal completa de movimiento (acelerómetro y giroscopio a 100
// muestras por segundo), para mostrarla en la app. La captura en sí la hace historial.js y lo
// crudo se guarda tal cual; esto solo saca unos números y una serie para la gráfica.

import * as w from './whoop5.js?v=20261228-1706';

/**
 * `tramas`: las tramas recibidas durante la captura. Devuelve cuántos segundos y muestras
 * llegaron, el tamaño medio de la aceleración (en reposo debe dar cerca de 1 g), el giro más
 * rápido y la serie del tamaño de la aceleración ({t: ms, tamano: g}).
 */
export function resumirMovimiento(tramas) {
  const segundos = tramas.filter(w.esMovimiento).map(w.leerMovimiento)
    .sort((a, b) => (a.reloj + a.fraccion) - (b.reloj + b.fraccion) || a.numero - b.numero);
  let muestrasAcel = 0, muestrasGiro = 0, suma = 0, giroMaximo = 0;
  const t = [], tamano = [];
  segundos.forEach((s, i) => {
    // Cada trama cubre un segundo; si dos traen la misma hora, se ponen una tras otra.
    const base = Math.max((s.reloj + s.fraccion) * 1000, i ? t[t.length - 1] + 10 : 0);
    for (let k = 0; k < s.acel.n; k++) {
      const m = Math.hypot(s.acel.x[k], s.acel.y[k], s.acel.z[k]);
      suma += m;
      t.push(base + k * 10);
      tamano.push(m);
    }
    for (let k = 0; k < s.giro.n; k++) giroMaximo = Math.max(giroMaximo, Math.hypot(s.giro.x[k], s.giro.y[k], s.giro.z[k]));
    muestrasAcel += s.acel.n;
    muestrasGiro += s.giro.n;
  });
  return {
    segundos: segundos.length,
    otras: tramas.length - segundos.length,          // tramas que llegaron y no son de movimiento
    muestrasAcel, muestrasGiro,
    tamanoMedio: muestrasAcel ? suma / muestrasAcel : null,
    giroMaximo: muestrasGiro ? giroMaximo : null,
    desde: segundos.length ? segundos[0].reloj : null,
    serie: { t, tamano },
  };
}
