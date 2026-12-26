// Pruebas del protocolo de la WHOOP 5.0 en JavaScript. No usa Bluetooth ni datos de nadie:
// las tramas de comando son las de referencia y lo demás se fabrica aquí mismo.
//
//     node software/app-movil/pruebas/probar-whoop5.mjs

import assert from 'node:assert/strict';
import * as w from '../js/whoop5.js';

const deHex = (h) => Uint8Array.from(h.match(/../g), (x) => parseInt(x, 16));

// ── Codificador: las mismas tramas de referencia que prueba el puente en Python ──
assert.equal(w.crc16(new TextEncoder().encode('123456789')), 0x4B37);
assert.equal(w.crc32(new TextEncoder().encode('123456789')), 0xCBF43926);
const REFERENCIA = [
  [1, w.SALUDO, [1], 'aa0108000001e67123019101363e5c8d'],
  [2, w.BATERIA, [0], 'aa0108000001e67123021a0079f16a20'],
  [3, w.RANGO, [0], 'aa0108000001e67123032200b5273736'],
  [4, w.PEDIR_HISTORIAL, [0], 'aa0108000001e67123041600c7c25288'],
  [5, w.ABORTAR_HISTORIAL, [0], 'aa0108000001e6712305140072caa6bb'],
  [6, w.RELOJ, [0], 'aa0108000001e67123060b00b57aba74'],
];
for (const [secuencia, comando, argumentos, esperado] of REFERENCIA) {
  assert.equal(w.aHex(w.armar(secuencia, comando, argumentos)), esperado, `comando ${comando}`);
}
assert.equal(w.aHex(w.confirmarTramo(0, deHex('41b6010010000000'))), 'aa0110000001e0d12300170141b6010010000000667da4fb');
assert.equal(w.aHex(w.ponerReloj(9, 1790000000)), 'aa0110000001e0d123090a803bb16a000000000067468ae9');
console.log('codificador: 8 tramas iguales a las de referencia');

// ── Solo lectura: los comandos peligrosos no se pueden armar ──
for (const prohibido of [23, 25, 33, 29, 32, 15, 142, 143, 144, 155, 10, 3, 14, 119]) {
  assert.throws(() => w.armar(1, prohibido), `dejó pasar el comando ${prohibido}`);
}
console.log('comandos fuera de la lista: rechazados');

// ── Lectores: tramas fabricadas con los mismos desplazamientos que usa la pulsera ──
function registro({ reloj, pulso, rr, movimiento, pasos, actividad, temp, estado }) {
  const cuerpo = new Uint8Array(112);
  const v = new DataView(cuerpo.buffer);
  cuerpo[0] = w.T_HISTORIAL; cuerpo[1] = w.DISPOSICION_SEGUNDO;
  v.setUint32(15 - 8, reloj, true);
  cuerpo[22 - 8] = pulso; cuerpo[23 - 8] = rr.length;
  rr.forEach((ms, k) => v.setUint16(24 - 8 + 2 * k, ms, true));
  v.setFloat32(41 - 8, movimiento, true);
  v.setUint16(57 - 8, pasos, true);
  cuerpo[63 - 8] = actividad;
  v.setUint16(73 - 8, Math.round(temp * 100), true);
  cuerpo[81 - 8] = estado << 4;
  return w.armarTrama(cuerpo, false);
}
const r1 = registro({ reloj: 1_800_000_000, pulso: 61, rr: [980, 1010], movimiento: 0.125, pasos: 345, actividad: 1, temp: 31.52, estado: 2 });
assert.equal(r1.length, w.LARGO_REGISTRO);
assert.ok(w.esRegistroSegundo(r1));
assert.deepEqual(w.leerRegistro(r1), { reloj: 1_800_000_000, pulso: 61, rr: [980, 1010], movimiento: 0.125, pasos: 345, actividad: 1, tempPiel: 31.52, estado: 2 });
assert.equal(w.leerRegistro(registro({ reloj: 5, pulso: 0, rr: [], movimiento: 0, pasos: 0, actividad: 255, temp: 0, estado: 0 })).tempPiel, null);

const cuerpoFin = new Uint8Array(21);
cuerpoFin[0] = w.T_META; cuerpoFin[2] = w.META_FIN;
new DataView(cuerpoFin.buffer).setUint32(3, 1_800_000_060, true);
cuerpoFin.set(deHex('0102030405060708'), 13);
const fin = w.armarTrama(cuerpoFin, false);
assert.equal(fin[8], w.T_META);
assert.deepEqual(w.leerMeta(fin), { clase: w.META_FIN, reloj: 1_800_000_060 });
assert.equal(w.aHex(w.fichaDeFin(fin)), '0102030405060708');

const cuerpoRango = new Uint8Array(5 + 65);
cuerpoRango.set([w.T_RESPUESTA, 7, w.RANGO, 3, w.EXITO]);
const vr = new DataView(cuerpoRango.buffer, 5);
vr.setUint32(5, 112474, true); vr.setUint32(9, 112968, true); vr.setUint32(13, 112474, true);
vr.setUint32(17, 16, true); vr.setUint32(21, 131072, true);
const rango = w.armarTrama(cuerpoRango, false);
const resp = w.leerRespuesta(rango);
assert.deepEqual([resp.comando, resp.origen, resp.resultado], [w.RANGO, 3, w.EXITO]);
const g = w.leerRango(resp.cuerpo);
assert.deepEqual([g.paginaLectura, g.paginaEscritura, g.paginaRecorte, g.paginasPendientes], [112474, 112968, 112474, 494]);
// El contador de páginas da la vuelta: pendientes nunca sale negativo.
vr.setUint32(9, 10, true); vr.setUint32(13, 131000, true);
assert.equal(w.leerRango(w.leerRespuesta(w.armarTrama(cuerpoRango, false)).cuerpo).paginasPendientes, 82);
console.log('lectores: registro, fin de tramo y rango bien interpretados');

// ── Ensamblador: tramas partidas en pedazos de 20 bytes y con basura en medio ──
const partes = [Uint8Array.of(0x00, 0x11), r1, Uint8Array.of(0xAA), rango, fin];
const flujo = new Uint8Array(partes.reduce((n, p) => n + p.length, 0));
partes.reduce((p, parte) => { flujo.set(parte, p); return p + parte.length; }, 0);
for (const paso of [20, 1, 7, 185, 4096]) {
  const e = new w.Ensamblador();
  const tramas = [];
  for (let i = 0; i < flujo.length; i += paso) tramas.push(...e.recibir(flujo.subarray(i, i + paso)));
  assert.equal(tramas.length, 3, `pedazos de ${paso}`);
  assert.equal(e.descartados, 3, `pedazos de ${paso}`);
  assert.equal(w.aHex(tramas[0]), w.aHex(r1));
  assert.equal(w.aHex(tramas[2]), w.aHex(fin));
}
// Una trama con un bit cambiado se descarta y la siguiente se recupera.
const mala = r1.slice(); mala[40] ^= 1;
const e2 = new w.Ensamblador();
const tramas2 = [...e2.recibir(mala), ...e2.recibir(fin)];
assert.equal(tramas2.length, 1);
assert.equal(tramas2[0][8], w.T_META);
console.log('ensamblador: tramas partidas, con basura y dañadas');
console.log('TODO BIEN');
