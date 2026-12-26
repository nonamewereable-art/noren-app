// Guion de Google de mentira, para probar la copia en la nube en esta computadora sin tocar
// ninguna cuenta. Corre el guion real (nube/guion-drive.gs) contra un Drive en memoria.
//
//   node software/app-movil/pruebas/guion-simulado.mjs [puerto]        (8772 si no se dice)
//
// Dirección para la app:  http://localhost:8772/macros/s/prueba/exec
// Clave de prueba:        clave-de-prueba-123
//
// Además:
//   GET  /estado          lo que hay en el Drive simulado y cuántos envíos llegaron
//   POST /reiniciar       Drive vacío otra vez
//   POST /fallar?n=2      los próximos n envíos responden con error del servidor
//   /macros/s/privado/exec     responde una página en vez de JSON
//   /macros/s/sin-permiso/exec responde algo que el navegador no deja leer, como un guion
//                              que no quedó abierto a «Cualquier usuario»

import http from 'node:http';
import { cargarGuion } from './google-simulado.mjs';

export const CLAVE_DE_PRUEBA = 'clave-de-prueba-123';
const puerto = Number(process.argv[2] || 8772);
const CABECERAS = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' };

let guion = cargarGuion({ clave: CLAVE_DE_PRUEBA });
let envios = [];
let porFallar = 0;
const ecos = new Map();
let consecutivo = 0;

const leer = (req) => new Promise((ok) => { const partes = []; req.on('data', (p) => partes.push(p)); req.on('end', () => ok(Buffer.concat(partes).toString('utf8'))); });
const json = (res, codigo, datos) => { res.writeHead(codigo, { ...CABECERAS, 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(datos)); };

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (req.method === 'OPTIONS') { res.writeHead(204, { ...CABECERAS, 'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Allow-Headers': 'content-type' }); res.end(); return; }

  if (req.method === 'GET' && url.pathname === '/estado') return json(res, 200, { ...guion.estado(), envios });
  if (req.method === 'POST' && url.pathname === '/reiniciar') { guion = cargarGuion({ clave: CLAVE_DE_PRUEBA }); envios = []; porFallar = 0; return json(res, 200, { ok: true }); }
  if (req.method === 'POST' && url.pathname === '/fallar') { porFallar = Number(url.searchParams.get('n') || 1); return json(res, 200, { ok: true }); }

  if (url.pathname === '/macros/s/sin-permiso/exec') {
    // Como un guion que no quedó abierto a «Cualquier usuario»: contesta una página de inicio
    // de sesión que el navegador no deja leer desde otra página (sin cabecera de permiso).
    await leer(req);
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end('<!doctype html><title>Iniciar sesión</title>');
    return;
  }
  if (url.pathname === '/macros/s/privado/exec') {
    await leer(req);
    res.writeHead(200, { ...CABECERAS, 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><title>Iniciar sesión</title><p>Inicia sesión para continuar.</p>');
    return;
  }

  if (req.method === 'POST' && url.pathname === '/macros/s/prueba/exec') {
    const texto = await leer(req);
    if (porFallar > 0) { porFallar--; res.writeHead(500, { ...CABECERAS, 'Content-Type': 'text/html' }); res.end('<p>Error del servidor</p>'); return; }
    let accion = null, nombre = null;
    try { const p = JSON.parse(texto); accion = p.accion; nombre = p.nombre || p.hoja || null; } catch { /* no era JSON */ }
    const respuesta = guion.recibir(texto);
    envios.push({ accion, nombre, caracteres: texto.length, ok: JSON.parse(respuesta).ok });
    // Como el guion de verdad: responde con una redirección a donde está el resultado.
    const id = String(++consecutivo);
    ecos.set(id, respuesta);
    res.writeHead(302, { ...CABECERAS, Location: `/eco?id=${id}` });
    res.end();
    return;
  }
  if (req.method === 'GET' && url.pathname === '/eco') {
    const respuesta = ecos.get(url.searchParams.get('id'));
    ecos.delete(url.searchParams.get('id'));
    if (respuesta == null) return json(res, 404, { ok: false });
    res.writeHead(200, { ...CABECERAS, 'Content-Type': 'application/json; charset=utf-8' });
    res.end(respuesta);
    return;
  }
  json(res, 404, { ok: false, error: 'no-existe' });
}).listen(puerto, '127.0.0.1', () => {
  console.log(`Guion simulado en http://localhost:${puerto}/macros/s/prueba/exec  (clave: ${CLAVE_DE_PRUEBA})`);
});
