// Pruebas del guion de Google (nube/guion-drive.gs) con un Google simulado.
//   node software/app-movil/pruebas/probar-guion.mjs
import assert from 'node:assert/strict';
import { cargarGuion } from './google-simulado.mjs';

const CLAVE = 'clave-de-prueba-123';
let pruebas = 0;
const prueba = (nombre, f) => { f(); pruebas++; console.log('  bien ·', nombre); };

prueba('Recién copiado, con la clave de ejemplo, no acepta nada', () => {
  const g = cargarGuion();
  assert.deepEqual(g.llamar({ clave: 'CAMBIA-ESTA-CLAVE', accion: 'probar' }), { ok: false, error: 'sin-clave' });
  assert.equal(g.estado().carpetas.length, 0);
});

prueba('Una clave corta tampoco sirve', () => {
  const g = cargarGuion({ clave: 'corta' });
  assert.equal(g.llamar({ clave: 'corta', accion: 'probar' }).error, 'sin-clave');
});

prueba('Con clave equivocada o sin clave rechaza, espera y no crea nada', () => {
  const g = cargarGuion({ clave: CLAVE });
  for (const clave of ['otra-clave-distinta', '', CLAVE + 'x', CLAVE.slice(0, -1), undefined, 12345, 'x'.repeat(5000)]) {
    assert.deepEqual(g.llamar({ clave, accion: 'archivo', nombre: 'a.csv', contenido: 'x' }), { ok: false, error: 'clave' });
  }
  assert.equal(g.cuenta.esperas, 7);
  assert.equal(g.estado().carpetas.length, 0);
  assert.equal(g.cuenta.cerrojos, 0);
});

prueba('Lo que no es JSON, lo vacío o lo enorme se rechaza sin romperse', () => {
  const g = cargarGuion({ clave: CLAVE });
  assert.equal(JSON.parse(g.recibir('esto no es json')).error, 'fallo');
  assert.equal(JSON.parse(g.recibir('')).error, 'grande');
  assert.equal(JSON.parse(g.recibir('null')).error, 'clave');
  assert.equal(g.llamar({ clave: CLAVE, accion: 'borrar-todo' }).error, 'accion');
});

prueba('Abrir la dirección en un navegador no revela nada del Drive', () => {
  const g = cargarGuion({ clave: CLAVE });
  assert.deepEqual(g.abrir(), { ok: true, guion: 'noren-copia', version: 1 });
  assert.equal(g.estado().carpetas.length, 0);
});

prueba('«probar» crea la carpeta y la hoja una sola vez', () => {
  const g = cargarGuion({ clave: CLAVE });
  const a = g.llamar({ clave: CLAVE, accion: 'probar' });
  const b = g.llamar({ clave: CLAVE, accion: 'probar' });
  assert.equal(a.ok, true);
  assert.equal(a.carpeta, 'NOREN datos');
  assert.deepEqual(a, b);
  const e = g.estado();
  assert.deepEqual(e.carpetas, ['NOREN datos']);
  assert.equal(e.libros.length, 1);
  assert.equal(e.libros[0].dentroDe, 'NOREN datos');
});

prueba('Guarda un archivo por día y lo reemplaza al volver a mandarlo', () => {
  const g = cargarGuion({ clave: CLAVE });
  const uno = g.llamar({ clave: CLAVE, accion: 'archivo', subcarpeta: 'segundos', nombre: '2026-12-25.csv', contenido: 'a,b\n1,2\n' });
  assert.deepEqual(uno, { ok: true, nombre: '2026-12-25.csv', caracteres: 8, nuevo: true });
  const dos = g.llamar({ clave: CLAVE, accion: 'archivo', subcarpeta: 'segundos', nombre: '2026-12-25.csv', contenido: 'a,b\n1,2\n3,4\n' });
  assert.equal(dos.nuevo, false);
  g.llamar({ clave: CLAVE, accion: 'archivo', subcarpeta: 'segundos', nombre: '2026-12-26.csv', contenido: 'a,b\n' });
  const archivos = g.estado().archivos;
  assert.deepEqual(archivos.map((a) => a.ruta), ['NOREN datos/segundos/2026-12-25.csv', 'NOREN datos/segundos/2026-12-26.csv']);
  assert.equal(archivos[0].renglones, 3);
  assert.deepEqual(g.estado().carpetas, ['NOREN datos', 'segundos']);
});

prueba('Guarda binarios que llegan en base64 y los cambia por el nuevo al repetir', () => {
  const g = cargarGuion({ clave: CLAVE });
  const uno = Buffer.from([0xaa, 0x01, 0x00, 0xff, 0x7f]).toString('base64');
  assert.deepEqual(g.llamar({ clave: CLAVE, accion: 'archivo', subcarpeta: 'crudo', nombre: '2026-12-25.bin', contenido: uno }), { ok: true, nombre: '2026-12-25.bin', caracteres: uno.length, nuevo: true });
  const dos = Buffer.from([1, 2, 3]).toString('base64');
  assert.equal(g.llamar({ clave: CLAVE, accion: 'archivo', subcarpeta: 'crudo', nombre: '2026-12-25.bin', contenido: dos }).nuevo, false);
  assert.deepEqual(g.estado().archivos, [{ ruta: 'NOREN datos/crudo/2026-12-25.bin', bytes: 3, inicio: [1, 2, 3] }]);
  assert.equal(g.llamar({ clave: CLAVE, accion: 'archivo', nombre: 'x.bin', contenido: 'esto no es base64 !!' }).error, 'vacio');
});

prueba('No acepta nombres que salgan de la carpeta ni otros tipos de archivo', () => {
  const g = cargarGuion({ clave: CLAVE });
  for (const nombre of ['../fuera.csv', 'a/b.csv', '..csv', '.oculto.csv', 'guion.gs', 'pagina.html', '', 'x'.repeat(90) + '.csv', 'a..b.csv']) {
    assert.equal(g.llamar({ clave: CLAVE, accion: 'archivo', nombre, contenido: 'x' }).error, 'nombre', nombre);
  }
  for (const subcarpeta of ['../x', 'a/b', '.x']) {
    assert.equal(g.llamar({ clave: CLAVE, accion: 'archivo', subcarpeta, nombre: 'a.csv', contenido: 'x' }).error, 'nombre', subcarpeta);
  }
  assert.equal(g.llamar({ clave: CLAVE, accion: 'archivo', nombre: 'a.csv', contenido: '' }).error, 'vacio');
  assert.equal(g.llamar({ clave: CLAVE, accion: 'archivo', nombre: 'a.csv', contenido: { no: 'texto' } }).error, 'vacio');
  assert.equal(g.estado().archivos.length, 0);
});

prueba('La hoja: añade días nuevos, reemplaza los que ya estaban y no acepta fórmulas', () => {
  const g = cargarGuion({ clave: CLAVE });
  const encabezados = ['fecha', 'sueno_h', 'nota'];
  let r = g.llamar({ clave: CLAVE, accion: 'filas', hoja: 'Resumen diario', encabezados, filas: [['2026-12-24', 7.5, 'bien'], ['2026-12-25', 6.1, '=IMPORTXML("http://x")']] });
  assert.deepEqual(r, { ok: true, nuevas: 2, cambiadas: 0 });
  r = g.llamar({ clave: CLAVE, accion: 'filas', hoja: 'Resumen diario', encabezados, filas: [['2026-12-25', 6.4, null], ['2026-12-26', 8, '+1'], [], 'no es fila'] });
  assert.deepEqual(r, { ok: true, nuevas: 1, cambiadas: 1 });
  const hoja = g.estado().libros[0].hojas[0];
  assert.equal(g.estado().libros[0].hojas.length, 1);            // aprovechó la pestaña vacía del libro nuevo
  assert.equal(hoja.nombre, 'Resumen diario');
  assert.equal(hoja.fijas, 1);
  assert.deepEqual(hoja.celdas, [
    ['fecha', 'sueno_h', 'nota'],
    ['2026-12-24', 7.5, 'bien'],
    ['2026-12-25', 6.4, ''],
    ['2026-12-26', 8, '+1'],
  ]);
});

prueba('La hoja guarda como texto lo que parecería fórmula', () => {
  const g = cargarGuion({ clave: CLAVE });
  g.llamar({ clave: CLAVE, accion: 'filas', hoja: 'Resumen diario', encabezados: ['fecha', 'nota'], filas: [['2026-12-25', '=1+1'], ['2026-12-26', '@x'], ['2026-12-27', Infinity]] });
  // El simulado quita el apóstrofo igual que la hoja real: si la fórmula hubiera pasado tal cual, aquí no habría texto.
  assert.deepEqual(g.estado().libros[0].hojas[0].celdas.slice(1), [['2026-12-25', '=1+1'], ['2026-12-26', '@x'], ['2026-12-27', '']]);
});

prueba('La hoja rechaza pedidos mal formados', () => {
  const g = cargarGuion({ clave: CLAVE });
  assert.equal(g.llamar({ clave: CLAVE, accion: 'filas', hoja: '../x', encabezados: ['a'], filas: [] }).error, 'nombre');
  assert.equal(g.llamar({ clave: CLAVE, accion: 'filas', hoja: 'Resumen', encabezados: [], filas: [] }).error, 'filas');
  assert.equal(g.llamar({ clave: CLAVE, accion: 'filas', hoja: 'Resumen', encabezados: ['a'], filas: 'x' }).error, 'filas');
  assert.equal(g.llamar({ clave: CLAVE, accion: 'filas', hoja: 'Resumen', encabezados: ['a'], filas: Array.from({ length: 401 }, (_, i) => [i]) }).error, 'filas');
  assert.equal(g.llamar({ clave: CLAVE, accion: 'filas', hoja: 'Resumen', encabezados: Array.from({ length: 61 }, (_, i) => `c${i}`), filas: [] }).error, 'filas');
});

prueba('Si borran la carpeta o la hoja, las vuelve a crear', () => {
  const g = cargarGuion({ clave: CLAVE });
  g.llamar({ clave: CLAVE, accion: 'archivo', nombre: 'a.csv', contenido: 'x' });
  g.raiz.carpetas[0].enPapelera = true;
  const r = g.llamar({ clave: CLAVE, accion: 'archivo', nombre: 'b.csv', contenido: 'y' });
  assert.equal(r.ok, true);
  assert.equal(g.raiz.carpetas.filter((c) => !c.enPapelera).length, 1);
  assert.equal(g.raiz.carpetas.length, 2);
});

console.log(`\nTODO BIEN (${pruebas} pruebas del guion)`);
