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
for (const prohibido of [23, 25, 33, 29, 32, 15, 142, 143, 144, 155, 10, 3, 14, 119, 19, 66, 67, 68, 69, 79, 122, 141]) {
  assert.throws(() => w.armar(1, prohibido), `dejó pasar el comando ${prohibido}`);
}
console.log('comandos fuera de la lista: rechazados');

// ── Vibración y alarma: tramas iguales a las publicadas por los proyectos abiertos ──
// Dos vienen de capturas de la app oficial (vibrar con secuencia 2 y poner alarma con
// secuencia 0x38); las demás, de sus pruebas de referencia.
assert.equal(w.aHex(w.vibrar(1, 1)), 'aa0114000001e1e1230113012f980000000000000000000098cb83a5');
assert.equal(w.aHex(w.vibrar(1, 3)), 'aa0114000001e1e1230113012f98000000000000000002001aa9b597');
assert.equal(w.aHex(w.vibrar(2, 2)), 'aa0114000001e1e1230213012f9800000000000000000100a090e5ad');
assert.equal(w.aHex(w.ponerAlarma(0x38, 1, 1772710140)), 'aa011c000001e3812338420401fc68a96900002f980000000000000000071e0089335b59');
assert.equal(w.aHex(w.leerAlarma(1, 1)), 'aa010c000001e74123014304010000000f085c70');
assert.equal(w.aHex(w.quitarAlarma(1, 1)), 'aa010c000001e7412301450201000000b21e4529');
assert.deepEqual([...w.ponerAlarma(1, 6, 1800000000, 120).subarray(11, 32)],
  [4, 6, 0x00, 0xD2, 0x49, 0x6B, 0, 0, 0x2F, 0x98, 0, 0, 0, 0, 0, 0, 0, 0, 7, 120, 0]);      // 1800000000 = 0x6B49D200
for (const mal of [() => w.vibrar(1, 0), () => w.vibrar(1, 9), () => w.vibrar(1, 1.5),
  () => w.ponerAlarma(1, 0, 1800000000), () => w.ponerAlarma(1, 7, 1800000000), () => w.ponerAlarma(1, 255, 1800000000),
  () => w.ponerAlarma(1, 1, 0), () => w.ponerAlarma(1, 1, 1800000000.5), () => w.ponerAlarma(1, 1, 1800000000, 29), () => w.ponerAlarma(1, 1, 1800000000, 121),
  () => w.leerAlarma(1, 0), () => w.quitarAlarma(1, 255), () => w.quitarAlarma(1, 0)]) {
  assert.throws(mal, `dejó pasar ${mal}`);
}
assert.equal(typeof w.probarAlarma, 'undefined');           // «probar alarma» (68) borra la guardada: no existe aquí

// Fuerza de la vibración: cambia solo el primer byte de efecto (47 a 51 en la biblioteca
// del chip: zumbido al 100, 80, 60, 40 y 20 %); la pausa y lo demás quedan igual.
assert.deepEqual(w.INTENSIDADES.map((i) => w.vibrar(1, 1, i)[12]), [47, 48, 49, 50, 51]);
assert.deepEqual(w.INTENSIDADES.map((i) => w.ponerAlarma(1, 1, 1800000000, 30, i)[19]), [47, 48, 49, 50, 51]);
assert.equal(w.aHex(w.vibrar(1, 1, 100)), w.aHex(w.vibrar(1, 1)));                       // sin decir nada, la de fábrica
assert.deepEqual([...w.vibrar(1, 2, 40).subarray(11, 23)], [1, 50, 0x98, 0, 0, 0, 0, 0, 0, 0, 0, 1]);
assert.deepEqual([...w.ponerAlarma(1, 2, 1800000000, 30, 20).subarray(19, 32)], [51, 0x98, 0, 0, 0, 0, 0, 0, 0, 0, 7, 30, 0]);
for (const mal of [() => w.vibrar(1, 1, 50), () => w.vibrar(1, 1, 0), () => w.vibrar(1, 1, '60'), () => w.ponerAlarma(1, 1, 1800000000, 30, 10), () => w.ponerAlarma(1, 1, 1800000000, 30, null)]) {
  assert.throws(mal, `dejó pasar ${mal}`);
}
console.log('vibración y alarma: 6 tramas iguales a las de referencia; lo inválido, rechazado');

// ── Eventos: uno real de una 5.0 (doble golpe) y uno fabricado con datos ──
const golpe = w.leerEvento(deHex('aa0110000100208130340e008089266a3d2a000030b8df92'));
assert.deepEqual([golpe.id, golpe.reloj, golpe.datos.length], [w.EV_DOBLE_GOLPE, 0x6a268980, 0]);
const termino = w.leerEvento(w.armarTrama(Uint8Array.from([w.T_EVENTO, 0, 100, 0, 0x80, 0x89, 0x26, 0x6a, 0, 0, 2, 0, 1, 2]), false));
assert.deepEqual([termino.id, [...termino.datos]], [w.EV_VIBRACION_TERMINO, [1, 2]]);
console.log('eventos: id, hora y datos');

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
