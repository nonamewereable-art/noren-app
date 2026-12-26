// Prueba del modo directo de la app contra UNA pulsera real, sin tocar la pantalla: maneja
// Chrome por su puerto de depuración y elige en su lista solo el aparato cuyo nombre es
// exactamente el que se le pasa. La app se abre con ?mirar=1: recibe un tramo del historial
// y NO lo confirma, así que la pulsera lo conserva.
//
// Hace falta porque el panel del navegador de la app de escritorio cancela la lista de
// aparatos Bluetooth. Pasos:
//   1. Detener el puente (la pulsera atiende a un solo aparato a la vez).
//   2. Arrancar la app:  python software/app-movil/pruebas/servir.py
//   3. Abrir Chrome sin ventana y con un perfil temporal:
//        chrome --headless=new --remote-debugging-port=9333 --user-data-dir=<carpeta temporal> about:blank
//   4. node software/app-movil/pruebas/probar-real.mjs "<nombre exacto de TU pulsera>" [puerto] [segundos]
//   5. Cerrar ese Chrome y borrar la carpeta temporal: guarda lecturas reales.
//
// El nombre va como argumento a propósito: no se escribe en el código, que puede publicarse.

const NOMBRE = process.argv[2];
const puerto = Number(process.argv[3] || 9333);
const duracion = Number(process.argv[4] || 90) * 1000;
if (!NOMBRE) { console.error('Falta el nombre exacto de la pulsera, por ejemplo "WHOOP 5B00000000".'); process.exit(2); }

const URL_APP = 'http://localhost:8770/?mirar=1&modo=directo';
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
const decir = (...a) => console.log(`[${new Date().toTimeString().slice(0, 8)}]`, ...a);
const plano = (id) => `(() => { const e = document.getElementById('${id}'); return e && !e.hidden ? e.innerText.replace(/\\n+/g, ' / ') : null; })()`;

let lista;
for (let i = 0; i < 40 && !lista; i++) {
  try { lista = await (await fetch(`http://127.0.0.1:${puerto}/json/list`)).json(); } catch { await esperar(250); }
}
if (!lista) throw new Error(`Chrome no responde en el puerto ${puerto}`);
const ws = new WebSocket(lista.find((t) => t.type === 'page').webSocketDebuggerUrl);
await new Promise((ok, mal) => { ws.onopen = ok; ws.onerror = () => mal(new Error('sin conexión al navegador')); });

let n = 0;
const pendientes = new Map();
const oyentes = new Set();
ws.onmessage = (m) => {
  const d = JSON.parse(m.data);
  if (d.id && pendientes.has(d.id)) {
    const { ok, mal } = pendientes.get(d.id);
    pendientes.delete(d.id);
    if (d.error) mal(new Error(d.error.message)); else ok(d.result);
  } else if (d.method) for (const f of oyentes) f(d);
};
const cdp = (method, params = {}) => new Promise((ok, mal) => { const id = ++n; pendientes.set(id, { ok, mal }); ws.send(JSON.stringify({ id, method, params })); });
const evaluar = async (expression, gesto = false) => {
  const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: gesto });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
};
const alCargar = () => new Promise((ok) => { const f = (d) => { if (d.method === 'Page.loadEventFired') { oyentes.delete(f); ok(); } }; oyentes.add(f); });
const enAlmacen = (cuerpo) => evaluar(`(async () => { const m = await import('/js/almacen.js'); const a = await m.abrirAlmacen('noren'); try { ${cuerpo} } finally { a.cerrar(); } })()`);

// Errores de la página.
oyentes.add((d) => {
  if (d.method === 'Runtime.exceptionThrown') decir('EXCEPCIÓN:', d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text);
  if (d.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(d.params.type)) decir('consola:', d.params.args.map((a) => a.value ?? a.description ?? '').join(' '));
});

// La lista de aparatos del navegador: solo se elige el nombre exacto; los demás ni se nombran.
let elegido = false;
oyentes.add((d) => {
  if (d.method !== 'DeviceAccess.deviceRequestPrompted') return;
  const mio = d.params.devices.find((x) => x.name === NOMBRE);
  if (!mio || elegido) return;
  elegido = true;
  cdp('DeviceAccess.selectPrompt', { id: d.params.id, deviceId: mio.id }).then(() => decir('elegida', NOMBRE), (e) => decir('no se pudo elegir:', e.message));
});

await cdp('Page.enable');
await cdp('Runtime.enable');
await cdp('DeviceAccess.enable');
await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });

let carga = alCargar();
await cdp('Page.navigate', { url: URL_APP });
await carga;
const bt = await evaluar(`(async () => ({ hay: !!navigator.bluetooth, disponible: navigator.bluetooth ? await navigator.bluetooth.getAvailability() : null }))()`);
decir('bluetooth:', JSON.stringify(bt));
if (!bt.hay || !bt.disponible) { decir('Este navegador no tiene Bluetooth disponible.'); process.exit(1); }

// Con la pulsera ya anotada, la app solo pide esa al navegador.
await enAlmacen(`await a.poner('dispositivo', ${JSON.stringify(NOMBRE)});`);
carga = alCargar();
await cdp('Page.reload');
await carga;
await esperar(2500);
decir('modo:', await evaluar(`document.body.dataset.fuente`));

await evaluar(`document.getElementById('conectar').click(); 'ok'`, true);
decir('toqué Conectar');

const inicio = Date.now();
let anterior = '';
let historial = null;
while (Date.now() - inicio < duracion) {
  await esperar(2000);
  const pantalla = JSON.stringify({ cabeza: await evaluar(`document.querySelector('header').innerText.replace(/\\n+/g, ' / ')`), tarjeta: await evaluar(plano('tarjeta-conectar')) });
  if (pantalla !== anterior) { decir('pantalla:', pantalla); anterior = pantalla; }
  historial = await enAlmacen(`return await a.leer('historial');`);
  if (historial && /sin confirmar/i.test(historial.detalle || '')) { await esperar(10000); break; }   // deja llegar pulso en vivo
  if (!elegido && Date.now() - inicio > 45000) { decir('La pulsera no apareció en 45 s: ¿está cerca y sin otro aparato conectado?'); break; }
}

const guardado = await enAlmacen(`return { historial: await a.leer('historial'), totales: await a.totales(), crudoPendiente: (await a.crudoPendiente()).length };`);
decir('guardado:', JSON.stringify(guardado));
for (const vista of ['ahora', 'pulsera']) {
  await evaluar(`document.querySelector('[data-vista="${vista}"]').click(); 'ok'`, true);
  await esperar(3000);
  decir(`vista ${vista}:`, (await evaluar(plano(`vista-${vista}`)) || '').slice(0, 700));
}
await evaluar(`document.getElementById('desconectar')?.click(); 'ok'`, true).catch(() => {});
await esperar(1500);
ws.close();

const bien = elegido && guardado.totales.lecturas > 0 && guardado.totales.del_historial > 0;
console.log(bien ? '\nTODO BIEN: conectó, llegó pulso en vivo y un tramo del historial (sin confirmarlo).' : '\nINCOMPLETO: revisa lo de arriba.');
process.exit(bien ? 0 : 1);
