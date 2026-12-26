// Pruebas de cómo se llenan y resumen los bloques por hora. Datos fabricados.
//
//     node software/app-movil/pruebas/probar-bloques.mjs

import assert from 'node:assert/strict';
import { bloqueVacio, ponerHistorial, ponerVivo, contar, resumirHora, DE_HISTORIAL, EN_VIVO } from '../js/bloques.js';

const H = 500_000;                    // una hora cualquiera
const base = H * 3600;
const registro = (s, extra = {}) => ({ reloj: base + s, pulso: 70, rr: [], movimiento: 0.01, pasos: 100, actividad: 0, tempPiel: 31.5, estado: 0, ...extra });

// ── El historial reemplaza a lo captado en vivo, y bajarlo dos veces no duplica ──
const b = bloqueVacio(H);
ponerVivo(b, Array.from({ length: 10 }, (_, k) => ({ ts: (base + k) * 1000 + 400, bpm: 60 + k, rr: [1000] })));
assert.equal(contar(b).pulso, 10);
assert.equal(contar(b).rr, 10);
const cinco = Array.from({ length: 5 }, (_, k) => registro(2 + k, { rr: k === 0 ? [900, 910] : [] }));
ponerHistorial(b, cinco);
ponerHistorial(b, cinco);
assert.deepEqual([...b.bpm.subarray(0, 10)], [60, 61, 70, 70, 70, 70, 70, 67, 68, 69]);
assert.deepEqual([...b.hay.subarray(0, 10)], [EN_VIVO, EN_VIVO, 1, 1, 1, 1, 1, EN_VIVO, EN_VIVO, EN_VIVO].map((v) => (v === 1 ? DE_HISTORIAL : v)));
assert.deepEqual([...b.rrS], [0, 1, 2, 2, 7, 8, 9]);
assert.deepEqual([...b.rrMs], [1000, 1000, 900, 910, 1000, 1000, 1000]);
const c = contar(b);
assert.deepEqual([c.pulso, c.historial, c.rr, c.primero, c.ultimo, c.ultimoHistorial], [10, 5, 7, base, base + 9, base + 6]);
// Lo en vivo no pisa un segundo que ya vino del historial.
ponerVivo(b, [{ ts: (base + 3) * 1000, bpm: 99, rr: [500] }]);
assert.equal(b.bpm[3], 70);
assert.equal(contar(b).rr, 7);
// Un segundo repetido dentro de la misma tanda: vale el último y sus RR no se suman.
const d = bloqueVacio(H);
ponerHistorial(d, [registro(5, { pulso: 50, rr: [1200] }), registro(5, { pulso: 55, rr: [1100, 1090] })]);
assert.equal(d.bpm[5], 55);
assert.deepEqual([...d.rrMs], [1100, 1090]);
// Registros de otra hora se ignoran.
ponerHistorial(d, [{ ...registro(0), reloj: base - 1 }, { ...registro(0), reloj: base + 3600 }]);
assert.equal(contar(d).historial, 1);
console.log('bloques: el historial reemplaza a lo en vivo sin duplicar');

// ── Resumen por minuto ──
const e = bloqueVacio(H);
const registros = [];
for (let s = 0; s < 600; s++) {
  // Minutos 0 a 4 despierto y caminando con pulso 80 a 99; minutos 5 a 9 dormido con pulso 50.
  const dormido = s >= 300;
  registros.push(registro(s, {
    pulso: dormido ? 50 : 80 + (s % 20), rr: [dormido ? 1200 + (s % 2) * 40 : 700],
    pasos: dormido ? 300 : s, actividad: dormido ? 0 : 1, estado: dormido ? 2 : 0,
    tempPiel: dormido ? 33 : 31, movimiento: dormido ? 0 : 0.2,
  }));
}
registros[30].pulso = 0;              // un segundo sin lectura no cuenta para el promedio
ponerHistorial(e, registros);
const r = resumirHora(e);
assert.deepEqual([r.seg[0], r.his[0], r.con[0], r.min[0], r.max[0]], [60, 60, 59, 80, 99]);
assert.ok(Math.abs(r.prom[1] - 89.5) < 1e-4);
assert.deepEqual([r.seg[7], r.con[7], r.prom[7], r.dorm[7], r.camina[7]], [60, 60, 50, 60, 0]);
assert.deepEqual([r.dorm[2], r.camina[2], r.pasosFin[2], r.pasosFin[9]], [0, 60, 179, 300]);
assert.ok(Math.abs(r.temp[0] - 31) < 1e-4 && Math.abs(r.temp[9] - 33) < 1e-4);
assert.ok(Math.abs(r.mov[0] - 0.2) < 1e-6 && r.mov[9] === 0);
assert.equal(r.seg[10], 0);
// HRV: el tramo dormido alterna 1200 y 1240 ms, así que RMSSD = 40; el despierto no varía.
// Al cambiar de golpe de 700 a 1200 ms, la limpieza descarta los tres primeros como artefacto.
assert.equal(r.pares[1], 296);
assert.ok(Math.abs(r.rmssd[1] - 40) < 1e-3, r.rmssd[1]);
assert.ok(r.pares[0] > 250 && r.rmssd[0] === 0);
assert.equal(r.pares[2], 0);
console.log('resumen por minuto y HRV por tramos de 5 minutos');
console.log('TODO BIEN');
