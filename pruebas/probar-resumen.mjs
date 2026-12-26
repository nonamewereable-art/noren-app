// Pruebas del resumen del día (sueño, recuperación, carga) con cinco días de datos inventados
// por la pulsera simulada.
//
//     node software/app-movil/pruebas/probar-resumen.mjs

import assert from 'node:assert/strict';
import { bloqueVacio, ponerHistorial, resumirHora, juntarMinutos, juntarHrv5 } from '../js/bloques.js';
import { fisiologia } from '../js/simulada.js';
import { resumenDelDia, recuperacion, cargaDelDia, periodosDeSueno, AJUSTES_BASE, ZONAS } from '../js/resumen.js';

// ── Una «fuente» en memoria con cinco días completos de la pulsera simulada ──
const DIA0 = new Date(2026, 10, 16).getTime();            // lunes 16 de noviembre, medianoche local
const DIAS = 5;
const filas = new Map();
let pasos = 0;
for (let t = DIA0 / 1000 - 6 * 3600; t < DIA0 / 1000 + DIAS * 86400; t += 3600) {
  const h = Math.floor(t / 3600);
  const b = bloqueVacio(h);
  const registros = [];
  for (let s = h * 3600; s < h * 3600 + 3600; s++) {
    const f = fisiologia(s);
    if (!f) { pasos = 0; continue; }
    pasos += f.pasos;
    registros.push({ reloj: s, pulso: f.pulso, rr: f.rr, movimiento: f.movimiento, pasos, actividad: f.actividad, tempPiel: f.temp, estado: f.estado });
  }
  ponerHistorial(b, registros);
  filas.set(h, resumirHora(b));
}
const entre = (desde, hasta) => [...filas.values()].filter((f) => f.h >= Math.floor(desde / 3600e3) && f.h <= Math.floor((hasta - 1) / 3600e3));
const fuente = {
  minutos: async (desde, hasta) => juntarMinutos(entre(desde, hasta), desde, hasta),
  hrv5: async (desde, hasta) => juntarHrv5(entre(desde, hasta), desde, hasta),
};

const dias = [];
for (let k = 0; k < DIAS; k++) dias.push(await resumenDelDia(fuente, DIA0 + k * 86400e3));

// ── Sueño: la simulada duerme de ~23:15–00:15 a ~06:30–07:45 ──
for (const [k, d] of dias.entries()) {
  assert.ok(d.sueno, `día ${k}: debe haber sueño`);
  const horas = d.sueno.dormidoMin / 60;
  assert.ok(horas > 6.2 && horas < 8.6, `día ${k}: durmió ${horas.toFixed(2)} h`);
  const acostada = new Date(d.sueno.inicio), levantada = new Date(d.sueno.fin);
  assert.ok(acostada.getHours() === 23 || acostada.getHours() === 0, `día ${k}: se durmió a las ${acostada.getHours()}`);
  assert.ok(levantada.getHours() === 6 || levantada.getHours() === 7, `día ${k}: despertó a las ${levantada.getHours()}`);
  assert.equal(d.sueno.pct, Math.min(100, Math.round(d.sueno.dormidoMin / 4.8)));
  assert.ok(d.sueno.eficiencia > 0.93 && d.sueno.eficiencia <= 1);
  // En la simulada, las noches impares (por número de día) tienen un desvelo de unos minutos a las 3:06,
  // y la pulsera tarda otros 15 minutos en volver a marcar dormido: 21 minutos «despierto en la noche».
  assert.ok(d.sueno.despertares <= 1);
  assert.equal(d.sueno.despiertoMin, d.sueno.enCamaMin - d.sueno.dormidoMin);
  assert.ok(d.sueno.despertares ? d.sueno.despiertoMin >= 20 && d.sueno.despiertoMin <= 22 : d.sueno.despiertoMin === 0, `día ${k}: ${d.sueno.despiertoMin} min despierto`);
  assert.ok(d.noche.hrv > 15 && d.noche.hrv < 90, `día ${k}: HRV ${d.noche.hrv}`);
  assert.ok(d.noche.pulsoReposo > 42 && d.noche.pulsoReposo < 58, `día ${k}: reposo ${d.noche.pulsoReposo}`);
  assert.ok(d.noche.temp > 32.8 && d.noche.temp < 34.2);
  assert.ok(d.registradoMin > 1400 && d.registradoMin <= 1440);
}
assert.ok(dias.some((d) => d.sueno.despertares === 1) && dias.some((d) => d.sueno.despertares === 0));
console.log('sueño: periodo principal, duración, despertares y medidas de la noche');

// Levantarse del todo menos de una hora no parte la noche; más de una hora, sí.
const falso = { dorm: new Uint8Array(600), lev: new Uint8Array(600) };
falso.dorm.fill(60, 0, 200); falso.dorm.fill(60, 230, 400); falso.dorm.fill(60, 470, 600);
const p = periodosDeSueno(falso, 0, 600);
assert.deepEqual(p.map((x) => [x.inicio, x.fin, x.dormido, x.despertares]), [[0, 400, 370, 1], [470, 600, 130, 0]]);
// Lo mismo si el resumen no trae la marca «despierto en la noche».
assert.deepEqual(periodosDeSueno({ dorm: falso.dorm }, 0, 600).map((x) => [x.inicio, x.fin]), [[0, 400], [470, 600]]);
console.log('sueño: levantarse menos de una hora queda dentro y más de una hora separa');

// Los ratos «despierto en la noche» no parten la noche, duren lo que duren. Es la forma de
// la noche que destapó el error (uno de 25 minutos la partía): dormido, 15 minutos despierto,
// dormido, 25, dormido, 90, dormido, 15, dormido, 10 al levantarse y despierto del todo.
const tramos = [[2, 40], [3, 15], [2, 200], [3, 25], [2, 200], [3, 90], [2, 90], [3, 15], [2, 50], [3, 10], [0, 30]];
const larga = { dorm: new Uint8Array(900), lev: new Uint8Array(900) };
let minuto = 20;                                          // 20 minutos despierto antes de dormir
for (const [estado, minutos] of tramos) {
  if (estado) (estado === 2 ? larga.dorm : larga.lev).fill(60, minuto, minuto + minutos);
  minuto += minutos;
}
assert.deepEqual(periodosDeSueno(larga, 0, 900).map((x) => [x.inicio, x.fin, x.dormido, x.despertares]), [[20, 745, 580, 4]]);
console.log('sueño: los ratos despierto en la noche quedan dentro de una sola noche');

// ── Carga: los días con entrenamiento (cada dos días) cargan mucho más ──
const cargas = dias.map((d) => d.carga.valor);
const entrena = dias.map((d) => d.carga.minutos[3] + d.carga.minutos[4] + d.carga.minutos[5] >= 25);
assert.ok(entrena.includes(true) && entrena.includes(false));
for (const [k, d] of dias.entries()) {
  assert.ok(d.carga.valor >= 0 && d.carga.valor <= 21);
  if (entrena[k]) assert.ok(d.carga.valor > 8 && d.carga.pico >= 150, `día ${k}: carga ${d.carga.valor}`);
  else assert.ok(d.carga.valor < 6 && d.carga.pico < 130, `día ${k}: carga ${d.carga.valor}`);
  assert.ok(d.pasos > 3000 && d.pasos < 40000, `día ${k}: ${d.pasos} pasos`);
}
// Una hora entera en zona 3 (peso 3): 180 puntos, carga 21·(1 − e^(−180/250)) = 10.78.
const unaHora = { con: new Uint8Array(60).fill(60), prom: new Float32Array(60).fill(60 + 0.75 * 125), max: new Uint8Array(60).fill(154) };
const c = cargaDelDia(unaHora, 0, 60, 60, 185);
assert.equal(c.minutos[ZONAS.findIndex((z) => z.nombre === 'Zona 3')], 60);
assert.ok(Math.abs(c.valor - 10.78) < 0.01, c.valor);
console.log(`carga: ${cargas.map((v) => v.toFixed(1)).join(', ')} (entrena: ${entrena.map((e) => (e ? 'sí' : 'no')).join(', ')})`);

// ── Recuperación: hace falta calibrar con 3 noches; luego compara contra lo habitual ──
assert.deepEqual([recuperacion(dias[0], []).motivo, recuperacion(dias[2], dias.slice(0, 2)).faltan], ['calibrando', 1]);
const r4 = recuperacion(dias[4], dias.slice(0, 4));
assert.ok(r4.valor >= 1 && r4.valor <= 99 && r4.base.noches === 4);
// Con todo igual a lo habitual queda cerca de 60 %; con mejor HRV y menos pulso, sube; al revés, baja.
const noche = (hrv, pulsoReposo, dormidoMin = 456) => ({ noche: { hrv, pulsoReposo, temp: 33.4 }, sueno: { dormidoMin, necesidadMin: 480 } });
const habituales = [noche(50, 52), noche(55, 51), noche(45, 53), noche(50, 52)];
const igual = recuperacion(noche(50, 52), habituales).valor;
const mejor = recuperacion(noche(68, 49), habituales).valor;
const peor = recuperacion(noche(33, 57, 300), habituales).valor;
assert.ok(igual >= 55 && igual <= 68, igual);
assert.ok(mejor > 80 && peor < 30, `${mejor} ${peor}`);
assert.equal(recuperacion({ noche: null }, habituales).motivo, 'sin-noche');
console.log(`recuperación: habitual ${igual} %, buena noche ${mejor} %, mala noche ${peor} %`);
console.log('TODO BIEN');
