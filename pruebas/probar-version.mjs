// Pruebas de la comprobación de versión (js/version.js).
//   node software/app-movil/pruebas/probar-version.mjs
import assert from 'node:assert/strict';
import { versionEnUso, versionPublicada, direccionActualizada, textoDeVersion } from '../js/version.js';

// El sello sale de la dirección con que se cargó el código.
assert.equal(versionEnUso('https://ejemplo.org/app/js/app.js?v=20261225-2130'), '20261225-2130');
assert.equal(versionEnUso('http://localhost:8770/js/app.js'), 'desarrollo');
assert.equal(versionEnUso('esto no es una dirección'), 'desarrollo');

// La publicada se pide siempre sin copia y con una dirección que no se repite.
const pedidos = [];
const responder = (cuerpo, ok = true, status = 200) => async (url, opciones) => { pedidos.push([url, opciones]); return { ok, status, json: async () => cuerpo }; };
assert.equal(await versionPublicada(responder({ version: '20261226-0715' }), 'https://ejemplo.org/app/?v=viejo'), '20261226-0715');
assert.match(pedidos[0][0], /^https:\/\/ejemplo\.org\/app\/version\.json\?t=\d+$/);
assert.deepEqual(pedidos[0][1], { cache: 'no-store' });
await assert.rejects(versionPublicada(responder({}, false, 404), 'https://ejemplo.org/app/'), /respondió 404/);
await assert.rejects(versionPublicada(responder({ version: '<script>' }), 'https://ejemplo.org/app/'), /inesperada/);
await assert.rejects(versionPublicada(responder({ otra: 1 }), 'https://ejemplo.org/app/'), /inesperada/);
await assert.rejects(versionPublicada(async () => { throw new Error('sin red'); }, 'https://ejemplo.org/app/'), /sin red/);

// Actualizar es volver a pedir la misma página con el sello nuevo, conservando lo demás.
assert.equal(direccionActualizada('https://ejemplo.org/app/', '20261226-0715'), 'https://ejemplo.org/app/?v=20261226-0715');
assert.equal(direccionActualizada('https://ejemplo.org/app/?v=viejo', '20261226-0715'), 'https://ejemplo.org/app/?v=20261226-0715');
assert.equal(direccionActualizada('https://ejemplo.org/app/?demo=1&v=viejo', '20261226-0715'), 'https://ejemplo.org/app/?demo=1&v=20261226-0715');

assert.equal(textoDeVersion('20261225-2130'), '25 dic 2026, 21:30');
assert.equal(textoDeVersion('20270105-0700'), '5 ene 2027, 07:00');
assert.equal(textoDeVersion('desarrollo'), 'En desarrollo (sin publicar)');
assert.equal(textoDeVersion('otra-cosa'), 'otra-cosa');

console.log('TODO BIEN');
