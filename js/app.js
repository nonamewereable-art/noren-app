// NOREN · app de la pulsera. Cuatro pantallas: Resumen (sueño, recuperación, carga),
// Ahora (en vivo), Día (lo guardado) y Pulsera (conexión y ajustes).
//
// Los datos llegan de una «fuente», que puede ser:
//   directo  esta app habla con la pulsera por Bluetooth y guarda todo aquí (directo.js)
//   puente   la computadora lee la pulsera y esta app le pregunta (puente.js)

import { Puente, FaltaPin } from './puente.js?v=20261228-1706';
import { Directo } from './directo.js?v=20261228-1706';
import { crearGrafica, hora } from './grafica.js?v=20261228-1706';
import { limpiar, variabilidad, mediana, resumen } from './metricas.js?v=20261228-1706';
import { resumenDelDia, recuperacion, cargaDelDia, nivelDeCarga, AJUSTES_BASE, ZONAS, VERSION_DEL_CALCULO } from './resumen.js?v=20261228-1706';
import { Nube, fechaLocal, esDireccionDeGuion } from './nube.js?v=20261228-1706';
import { versionEnUso, versionPublicada, direccionActualizada, textoDeVersion } from './version.js?v=20261228-1706';

const $ = (id) => document.getElementById(id);
const parametros = new URLSearchParams(location.search);
const DEMO = parametros.has('demo');
const PRUEBAS = parametros.has('pruebas');      // ?pruebas: enseña las tarjetas de prueba que no son para el uso diario
const EN_ESTA_COMPU = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);     // la app servida para desarrollo

const VENTANA_PULSO = 5 * 60e3;     // lo que muestra la gráfica en vivo
const VENTANA_RR = 2 * 60e3;        // ventana de la variabilidad en vivo
const VIEJO_MS = 6000;              // sin lecturas en este tiempo, la cifra ya no es «ahora»
const TRAMO_HRV = 5 * 60e3;
const NOCHES_DE_REFERENCIA = 14;

const num = (v, decimales = 0) => (v == null || !Number.isFinite(v)) ? '—'
  : v.toLocaleString('es-MX', { maximumFractionDigits: decimales, minimumFractionDigits: decimales });

// ───────────────────────────── estado de la app ─────────────────────────────

let fuente = null;              // de dónde salen los datos
let directo = false;            // true: Bluetooth de este aparato; false: puente de la computadora
let hayPuenteCerca = false;     // la página viene de un puente que responde
const vivo = { t: [], bpm: [], rrT: [], rrMs: [] };
let lector = null;              // estado que informa la fuente (fase, pulsera, batería…)
let totales = null;
let enlaceAbierto = false;
let desfase = 0;                // reloj de la fuente menos reloj de este equipo (ms)
let ultimaLlegada = 0;          // cuándo llegó aquí la última lectura
let vista = 'resumen';
let dia = inicioDelDia(Date.now());
let cargandoDia = 0;
let cargandoResumen = 0;
let errorDeConexion = null;
let historialVisto = { fase: null, registros: 0 };   // lo último que se supo de la bajada
const resumenes = new Map();    // día -> promesa de su resumen
let nube = null;                // copia en Google Drive (solo en modo directo)
let errorDeNube = null;

const ahoraFuente = () => Date.now() + desfase;

function inicioDelDia(ms) { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); }
function diaSiguiente(ms) { const d = new Date(ms); d.setDate(d.getDate() + 1); return d.getTime(); }
function diaAnterior(ms) { const d = new Date(ms); d.setDate(d.getDate() - 1); return d.getTime(); }

// ───────────────────────────────── ajustes ──────────────────────────────────

function leerAjustes() {
  try { return { ...AJUSTES_BASE, ...JSON.parse(localStorage.getItem('noren-ajustes') || '{}') }; } catch { return { ...AJUSTES_BASE }; }
}
let ajustes = leerAjustes();

function prepararAjustes() {
  const campos = [['ajuste-maximo', 'pulsoMaximo', 120, 230], ['ajuste-sueno', 'horasDeSueno', 4, 12]];
  for (const [id, clave, min, max] of campos) {
    const campo = $(id);
    campo.value = ajustes[clave];
    campo.addEventListener('change', () => {
      const v = Number(campo.value);
      if (!(v >= min && v <= max)) { campo.value = ajustes[clave]; return; }
      ajustes = { ...ajustes, [clave]: v };
      try { localStorage.setItem('noren-ajustes', JSON.stringify(ajustes)); } catch { /* sin almacenamiento */ }
      resumenes.clear();
    });
  }
}

// ───────────────────────────────── gráficas ─────────────────────────────────

const gVivo = crearGrafica($('grafica-vivo'), {
  nombre: 'Pulso de los últimos 5 minutos', unidad: 'lpm', rangoMinimo: 20, huecoMs: 4000,
  puntoFinal: true, segundos: true, vacio: 'Aún no llegan lecturas de la pulsera.',
  dominioX: () => [ahoraFuente() - VENTANA_PULSO, ahoraFuente()],
  tabla: (d) => ({ columnas: ['Hora', 'Pulso promedio (lpm)'], filas: agrupar(d.x, d.y, 15e3).map((f) => [hora(f.t, true), num(f.prom)]) }),
});

const gRR = crearGrafica($('grafica-rr'), {
  nombre: 'Intervalo entre latidos de los últimos 2 minutos', unidad: 'ms', rangoMinimo: 120, huecoMs: 2500,
  segundos: true, vacio: 'La pulsera aún no entrega intervalos. Llegan cuando estás quieto y la señal es buena.',
  dominioX: () => [ahoraFuente() - VENTANA_RR, ahoraFuente()],
  tabla: (d) => ({ columnas: ['Hora', 'Intervalo (ms)'], filas: d.x.map((x, i) => [hora(x, true), num(d.y[i])]).reverse() }),
});

let dominioDia = null;
const gDia = crearGrafica($('grafica-dia'), {
  nombre: 'Pulso del día', unidad: 'lpm', rangoMinimo: 30, huecoMs: 150e3, franja: true, alto: 200,
  vacio: 'No hay lecturas guardadas de este día.', dominioX: () => dominioDia,
  tabla: (d) => ({
    columnas: ['Hora', 'Promedio', 'Mínimo', 'Máximo'],
    filas: agrupar(d.x, d.y, 15 * 60e3, d.min, d.max).map((f) => [hora(f.t), num(f.prom), num(f.min), num(f.max)]),
  }),
});

const gHrv = crearGrafica($('grafica-hrv'), {
  nombre: 'HRV del día', unidad: 'ms', rangoMinimo: 20, huecoMs: TRAMO_HRV * 1.5, puntos: true,
  vacio: 'Aún no hay tramos de 5 minutos con suficientes latidos seguidos.', dominioX: () => dominioDia,
  etiquetaX: (d, i) => `${hora(d.x[i] - TRAMO_HRV / 2)} a ${hora(d.x[i] + TRAMO_HRV / 2)} · ${d.pares[i]} parejas`,
  tabla: (d) => ({ columnas: ['Tramo', 'RMSSD (ms)', 'Parejas de latidos'], filas: d.x.map((x, i) => [hora(x - TRAMO_HRV / 2), num(d.y[i]), num(d.pares[i])]) }),
});

/** Promedio (y mínimo/máximo) por tramos de `paso` ms, para las tablas. */
function agrupar(x, y, paso, min, max) {
  const tramos = new Map();
  for (let i = 0; i < x.length; i++) {
    if (y[i] == null) continue;
    const t = Math.floor(x[i] / paso) * paso;
    let a = tramos.get(t);
    if (!a) { a = { t, suma: 0, n: 0, min: Infinity, max: -Infinity }; tramos.set(t, a); }
    a.suma += y[i]; a.n++;
    a.min = Math.min(a.min, min ? min[i] : y[i]); a.max = Math.max(a.max, max ? max[i] : y[i]);
  }
  return [...tramos.values()].sort((a, b) => b.t - a.t).map((a) => ({ t: a.t, prom: a.suma / a.n, min: a.min, max: a.max }));
}

// ───────────────────────────────── en vivo ──────────────────────────────────

function recortarVivo() {
  const limite = ahoraFuente() - VENTANA_PULSO - 5000;
  let k = 0; while (k < vivo.t.length && vivo.t[k] < limite) k++;
  if (k) { vivo.t.splice(0, k); vivo.bpm.splice(0, k); }
  k = 0; while (k < vivo.rrT.length && vivo.rrT[k] < limite) k++;
  if (k) { vivo.rrT.splice(0, k); vivo.rrMs.splice(0, k); }
}

function agregarLectura(l) {
  if (vivo.t.length && l.ts <= vivo.t[vivo.t.length - 1]) return;      // repetida
  vivo.t.push(l.ts); vivo.bpm.push(l.bpm);
  for (const ms of l.rr || []) { vivo.rrT.push(l.ts); vivo.rrMs.push(ms); }
  ultimaLlegada = Date.now();
}

async function cargarRecientes() {
  const r = await fuente.recientes(Math.round(VENTANA_PULSO / 1000));
  vivo.t = [...r.pulso.t]; vivo.bpm = [...r.pulso.bpm]; vivo.rrT = [...r.rr.t]; vivo.rrMs = [...r.rr.ms];
  if (vivo.t.length) ultimaLlegada = Date.now() - Math.max(0, ahoraFuente() - vivo.t[vivo.t.length - 1]);
}

/** Por qué no hay pulso en vivo, en palabras. null = sí debería haber. */
function motivoSinVivo() {
  if (!directo) {
    if (!enlaceAbierto) return 'Sin conexión con la computadora';
    if (!lector || lector.fase === 'sin-elegir') return 'Falta elegir tu pulsera (pestaña Pulsera)';
    return lector.fase !== 'conectado' ? 'Buscando la pulsera…' : null;
  }
  if (!lector) return 'Abriendo…';
  switch (lector.fase) {
    case 'conectado': return null;
    case 'sin-bluetooth': return 'Este navegador no tiene Bluetooth';
    case 'conectando': case 'buscando': return 'Buscando la pulsera…';
    default: return 'Pulsera sin conectar';
  }
}

function pintarAhora() {
  recortarVivo();
  const ahora = ahoraFuente();
  const n = vivo.t.length;
  const edad = ultimaLlegada ? Date.now() - ultimaLlegada : Infinity;
  const fresco = n > 0 && edad < VIEJO_MS;
  const ultimo = n ? vivo.bpm[n - 1] : null;

  $('pulso-ahora').textContent = fresco && ultimo > 0 ? num(ultimo) : '—';
  document.querySelector('.heroe').dataset.viejo = fresco ? 'no' : 'si';
  let nota = motivoSinVivo();
  if (!nota) {
    if (!n) nota = 'Esperando la primera lectura';
    else if (!fresco) nota = `Sin lecturas desde hace ${duracion(edad)}. La pulsera no manda pulso si no está puesta.`;
    else if (!(ultimo > 0)) nota = 'La pulsera no tiene lectura. ¿Está bien puesta?';
    else nota = 'En vivo';
  }
  $('pulso-nota').textContent = nota;

  // Variabilidad de los últimos 2 minutos
  const v = variabilidad(vivo.rrT, vivo.rrMs, ahora - VENTANA_RR);
  const suficiente = v.pares >= 20;
  $('rmssd-ahora').textContent = suficiente ? num(v.rmssd) : '—';
  $('rmssd-nota').textContent = suficiente ? `últimos 2 min · ${v.pares} parejas de latidos`
    : `faltan latidos seguidos (${v.pares} de 20). Quédate quieto.`;
  const ultimoRR = vivo.rrMs.length && ahora - vivo.rrT[vivo.rrT.length - 1] < VIEJO_MS ? vivo.rrMs[vivo.rrMs.length - 1] : null;
  $('rr-ahora').textContent = num(ultimoRR);

  // Gráfica de pulso
  const y = vivo.bpm.map((b) => (b > 0 ? b : null));
  gVivo.pintar({ x: vivo.t, y });
  const r = resumen(y);
  $('resumen-5min').textContent = r.n ? `Mínimo ${num(r.min)} · promedio ${num(r.prom)} · máximo ${num(r.max)} lpm` : '';

  // Gráfica de intervalos: cada latido en su momento aproximado
  const ok = limpiar(vivo.rrT, vivo.rrMs);
  const x = [], yy = [];
  for (let i = 0; i < vivo.rrMs.length; i++) {
    if (!ok[i] || vivo.rrT[i] < ahora - VENTANA_RR) continue;
    let despues = 0;      // intervalos posteriores que llegaron en la misma notificación
    for (let j = i + 1; j < vivo.rrMs.length && vivo.rrT[j] === vivo.rrT[i]; j++) despues += vivo.rrMs[j];
    x.push(vivo.rrT[i] - despues); yy.push(vivo.rrMs[i]);
  }
  gRR.pintar({ x, y: yy });
}

function duracion(ms) {
  const s = Math.round(ms / 1000);
  if (s < 90) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 90) return `${m} min`;
  const h = Math.floor(m / 60);
  return `${h} h ${m % 60} min`;
}

const horasYMinutos = (min) => (min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')} min`);

// ─────────────────────────── cabecera y conexión ────────────────────────────

function pintarEnlace() {
  const caja = $('enlace');
  let estado = 'espera', texto = 'Conectando…';
  const h = (lector && lector.historial) || {};
  const bajando = lector && lector.fase === 'conectado' && h.fase === 'bajando';
  if (!directo && !enlaceAbierto) { estado = 'mal'; texto = 'Sin conexión'; }
  else if (!lector) { texto = directo ? 'Abriendo…' : 'Conectando…'; }
  else if (bajando) { texto = h.avance != null && h.registros ? `Bajando… ${Math.round(h.avance * 100)} %` : 'Bajando historial…'; }
  else if (lector.fase === 'conectado') { estado = 'bien'; texto = lector.bateria != null ? `Conectada · ${lector.bateria} %` : 'Conectada'; }
  else if (lector.fase === 'sin-bluetooth') { estado = 'mal'; texto = 'Sin Bluetooth'; }
  else if (lector.fase === 'sin-elegir') { estado = 'apagado'; texto = directo ? 'Sin conectar' : 'Elige tu pulsera'; }
  else if (lector.fase === 'desconectado') { estado = 'apagado'; texto = 'Sin conectar'; }
  else if (lector.fase === 'error') { estado = 'mal'; texto = 'Problema de Bluetooth'; }
  else { texto = 'Buscando la pulsera…'; }
  caja.dataset.estado = estado;
  $('enlace-texto').textContent = texto;
  pintarConexion();
}

/** Tarjeta de arriba, solo en modo directo: conectar, emparejar o avance de la bajada. */
function pintarConexion() {
  const tarjeta = $('tarjeta-conectar');
  if (!directo || !lector) { tarjeta.hidden = true; return; }
  const h = lector.historial || {};
  let titulo = null, nota = '', boton = null, avance = null;
  switch (lector.fase) {
    case 'sin-bluetooth':
      titulo = 'Este navegador no tiene Bluetooth';
      nota = 'En iPhone, abre esta página dentro de la app Bluefy. En Android o en computadora, usa Chrome o Edge. Lo ya guardado se puede ver igual.';
      break;
    case 'sin-elegir':
      titulo = 'Conecta tu pulsera';
      nota = 'Tenla cerca. Al tocar Conectar, elige la tuya en la lista que muestra el navegador.';
      boton = 'Conectar';
      break;
    case 'desconectado':
      titulo = 'Pulsera sin conectar';
      nota = lector.detalle || 'Toca Conectar para ver el pulso en vivo y bajar lo que la pulsera guardó.';
      boton = 'Conectar';
      break;
    case 'error':
      titulo = 'No se pudo conectar';
      nota = `${lector.detalle || ''} Se reintenta sola; también puedes tocar Reintentar.`.trim();
      boton = 'Reintentar';
      break;
    case 'conectando': case 'buscando':
      titulo = 'Conectando con la pulsera…';
      nota = lector.detalle || 'Tenla cerca.';
      break;
    case 'conectado':
      if (h.fase === 'bajando' && h.registros) {
        titulo = 'Bajando lo que guardó la pulsera';
        nota = `${h.avance != null ? `${Math.round(h.avance * 100)} % · ` : ''}${num(h.registros)} segundos. Deja la app abierta y la pulsera cerca.`;
        avance = h.avance ?? 0;
      } else if (h.fase === 'sin-emparejar') {
        titulo = 'Falta emparejar la pulsera';
        nota = 'Quítatela y espera a que se apaguen las luces verdes. Tómala por los lados y golpea la parte de arriba con dos dedos, sin parar, hasta que parpadee en azul. Luego toca Reintentar y acepta el aviso de emparejamiento.';
        boton = 'Reintentar';
      } else if (h.fase === 'retenido') {
        titulo = 'La pulsera no entrega su historial';
        nota = 'Aceptó el pedido pero no mandó nada. Queda el pulso en vivo mientras la app esté abierta.';
      } else if (h.fase === 'error') {
        titulo = 'No se pudo leer el historial';
        nota = h.detalle || '';
        boton = 'Reintentar';
      }
      break;
    default:
  }
  if (errorDeConexion && lector.fase !== 'conectado' && lector.fase !== 'conectando') nota = errorDeConexion;
  tarjeta.hidden = !titulo;
  if (!titulo) return;
  $('conectar-titulo').textContent = titulo;
  $('conectar-nota').textContent = nota;
  const barra = $('conectar-avance');
  barra.hidden = avance == null;
  if (avance != null) { barra.firstElementChild.style.width = `${Math.round(avance * 100)}%`; barra.setAttribute('aria-valuenow', Math.round(avance * 100)); }
  $('conectar').hidden = !boton;
  if (boton) $('conectar').textContent = boton;
}

async function conectar() {
  errorDeConexion = null;
  try {
    // «Reintentar» con la conexión abierta: cerrar y volver a abrir rehace el emparejamiento.
    if (lector && lector.fase === 'conectado') await fuente.desconectar();
    await fuente.conectar();
  } catch (e) {
    if (e && e.name === 'NotFoundError') return;                       // la persona cerró la lista sin elegir
    errorDeConexion = e && e.message ? e.message : String(e);
  }
  pintarEnlace();
}

// ────────────────────────────────── resumen ─────────────────────────────────

function tituloDelDia(ms) {
  const hoy = inicioDelDia(Date.now());
  const fecha = new Date(ms).toLocaleDateString('es-MX', { weekday: 'short', day: 'numeric', month: 'short' });
  if (ms === hoy) return `Hoy, ${fecha}`;
  if (ms === diaAnterior(hoy)) return `Ayer, ${fecha}`;
  return fecha;
}

function resumenDe(d) {
  if (!resumenes.has(d)) {
    const promesa = resumenDelDia(fuente, d, ajustes).catch((e) => { resumenes.delete(d); throw e; });
    resumenes.set(d, promesa);
  }
  return resumenes.get(d);
}

function ponerAnillo(id, parte, cifra, unidad, nota) {
  const caja = $(id);
  const largo = 2 * Math.PI * 42;
  const p = parte == null ? 0 : Math.max(0, Math.min(1, parte));
  const arco = caja.querySelector('.anillo-valor');
  arco.style.strokeDasharray = `${(p * largo).toFixed(1)} ${largo.toFixed(1)}`;
  arco.style.visibility = p > 0 ? 'visible' : 'hidden';      // sin valor no se dibuja ni el punto del extremo
  const texto = caja.querySelector('.anillo-cifra span');
  texto.textContent = cifra;
  if (unidad) { const u = document.createElement('small'); u.textContent = unidad; texto.append(u); }
  caja.querySelector('.nota').textContent = nota;
}

function contraHabitual(valor, habitual, unidad, decimales = 0) {
  if (valor == null || habitual == null) return '';
  const d = valor - habitual;
  const redondo = Math.abs(d) < 0.5 * 10 ** -decimales;
  return redondo ? 'igual que tu habitual' : `${d > 0 ? '+' : '−'}${num(Math.abs(d), decimales)} ${unidad} contra tu habitual`;
}

function pintarBotonesDeDia() {
  const hoy = inicioDelDia(Date.now());
  const primero = totales && totales.primera ? inicioDelDia(totales.primera) : hoy;
  for (const id of ['dia-siguiente', 'resumen-siguiente']) $(id).disabled = dia >= hoy;
  for (const id of ['dia-anterior', 'resumen-anterior']) $(id).disabled = dia <= primero;
  $('titulo-dia').textContent = tituloDelDia(dia);
  $('titulo-resumen').textContent = tituloDelDia(dia);
}

/** El resumen de un día con su recuperación y su carga, contra las noches anteriores con datos (hasta 14). */
async function resumenCompleto(d) {
  const anteriores = [];
  const primero = totales && totales.primera ? inicioDelDia(totales.primera) : d;
  for (let x = diaAnterior(d), k = 0; k < NOCHES_DE_REFERENCIA && x >= primero; x = diaAnterior(x), k++) anteriores.push(x);
  const [hoy, ...previos] = await Promise.all([resumenDe(d), ...anteriores.map(resumenDe)]);
  const rec = recuperacion(hoy, previos);
  const n = hoy.noche;
  // Sin noche medida, la carga usa el pulso en reposo habitual en vez de un valor fijo.
  const carga = !(n && n.pulsoReposo) && rec.base.pulsoReposo
    ? cargaDelDia(hoy.minutos, hoy.aDia, hoy.bDia, rec.base.pulsoReposo, ajustes.pulsoMaximo) : hoy.carga;
  return { hoy, rec, carga };
}

async function cargarResumen() {
  const turno = ++cargandoResumen;
  pintarBotonesDeDia();
  const vistaResumen = $('vista-resumen');
  vistaResumen.dataset.cargando = 'si';

  let completo;
  try {
    completo = await resumenCompleto(dia);
  } catch (e) {
    if (e instanceof FaltaPin) pedirPin();
    return;
  } finally {
    if (turno === cargandoResumen) delete vistaResumen.dataset.cargando;
  }
  if (turno !== cargandoResumen) return;      // ya se pidió otro día

  const { hoy, rec, carga } = completo;
  const base = rec.base;
  const s = hoy.sueno, n = hoy.noche;

  ponerAnillo('anillo-sueno', s ? s.pct / 100 : null, s ? String(s.pct) : '—', s ? '%' : '',
    s ? `${horasYMinutos(s.dormidoMin)} de ${num(ajustes.horasDeSueno, ajustes.horasDeSueno % 1 ? 1 : 0)} h` : 'sin sueño medido');
  let notaRec = `contra tus últimas ${base.noches} noches`;
  if (rec.valor == null) {
    notaRec = rec.motivo === 'calibrando'
      ? `calibrando: ${rec.faltan === 1 ? 'falta 1 noche' : `faltan ${rec.faltan} noches`}` : 'sin noche medida';
  }
  ponerAnillo('anillo-recuperacion', rec.valor == null ? null : rec.valor / 100, rec.valor == null ? '—' : String(rec.valor), rec.valor == null ? '' : '%', notaRec);
  ponerAnillo('anillo-carga', carga.valor == null ? null : carga.valor / 21, carga.valor == null ? '—' : num(carga.valor, 1), '',
    carga.valor == null ? 'sin pulso este día' : `${nivelDeCarga(carga.valor)} · de 21`);

  $('res-hrv').textContent = n ? num(n.hrv) : '—';
  $('res-hrv-nota').textContent = !n ? 'sin noche medida' : n.hrv == null ? 'pocos latidos seguidos esta noche'
    : contraHabitual(n.hrv, base.hrv, 'ms') || 'mediana mientras dormías';
  $('res-reposo').textContent = n ? num(n.pulsoReposo) : '—';
  $('res-reposo-nota').textContent = !n ? 'sin noche medida' : contraHabitual(n.pulsoReposo, base.pulsoReposo, 'lpm') || 'lo más bajo mientras dormías';
  $('res-temp').textContent = n ? num(n.temp, 1) : '—';
  $('res-temp-nota').textContent = !n ? 'sin noche medida' : contraHabitual(n.temp, base.temp, '°C', 1) || 'promedio mientras dormías';
  $('res-pasos').textContent = hoy.registradoMin ? num(hoy.pasos) : '—';
  $('res-pasos-nota').textContent = hoy.registradoMin ? `con ${horasYMinutos(hoy.registradoMin)} registrados` : 'sin datos de este día';

  pintarSueno(hoy);
  pintarZonas(carga);
}

function pintarSueno(r) {
  const s = r.sueno, m = r.minutos;
  const tira = $('sueno-tira'), dl = $('sueno-datos');
  dl.textContent = '';
  tira.hidden = !s;
  if (!s) {
    $('sueno-nota').textContent = r.registradoMin || m.seg.some((v) => v)
      ? 'La pulsera no marcó sueño en esta noche. Si dormiste con ella puesta, puede que aún falte bajar esos datos.'
      : 'Sin datos de esta noche.';
    return;
  }
  $('sueno-nota').textContent = 'Según lo que la pulsera marcó como dormido.';
  const svg = tira.querySelector('svg');
  while (svg.lastElementChild && svg.lastElementChild.tagName !== 'title') svg.lastElementChild.remove();
  const ancho = 600 / (s.b - s.a);
  // Tramos seguidos del mismo estado, con 2 px de separación entre ellos.
  for (let i = s.a; i < s.b;) {
    const dormido = m.dorm[i] >= 30;
    let j = i + 1;
    while (j < s.b && (m.dorm[j] >= 30) === dormido) j++;
    const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    rect.setAttribute('x', ((i - s.a) * ancho + (i > s.a ? 1 : 0)).toFixed(2));
    rect.setAttribute('width', Math.max(0.5, (j - i) * ancho - (i > s.a ? 1 : 0) - (j < s.b ? 1 : 0)).toFixed(2));
    rect.setAttribute('y', dormido ? 0 : 10); rect.setAttribute('height', dormido ? 34 : 14);
    rect.setAttribute('rx', 2);
    rect.setAttribute('class', dormido ? 'dormido' : 'despierto');
    const titulo = document.createElementNS('http://www.w3.org/2000/svg', 'title');
    titulo.textContent = `${dormido ? 'Dormido' : 'Despierto'} de ${hora(m.t0 + i * 60000)} a ${hora(m.t0 + j * 60000)} (${horasYMinutos(j - i)})`;
    rect.append(titulo);
    svg.append(rect);
    i = j;
  }
  $('sueno-tira-titulo').textContent = `Noche de ${hora(s.inicio)} a ${hora(s.fin)}: ${horasYMinutos(s.dormidoMin)} dormido`;
  $('sueno-desde').textContent = hora(s.inicio);
  $('sueno-hasta').textContent = hora(s.fin);
  fila(dl, 'Se durmió', hora(s.inicio));
  fila(dl, 'Despertó', hora(s.fin));
  fila(dl, 'Dormido', horasYMinutos(s.dormidoMin));
  fila(dl, 'En cama', `${horasYMinutos(s.enCamaMin)} (${Math.round(s.eficiencia * 100)} % dormido)`);
  fila(dl, 'Despierto en la noche', s.despertares ? `${horasYMinutos(s.despiertoMin)}, en ${s.despertares === 1 ? '1 vez' : `${num(s.despertares)} veces`}` : 'nada');
  if (s.siestasMin) fila(dl, 'Siestas', horasYMinutos(s.siestasMin));
}

function pintarZonas(carga) {
  const ul = $('zonas');
  ul.textContent = '';
  if (carga.valor == null) { $('carga-nota').textContent = 'Sin pulso guardado este día.'; return; }
  $('carga-nota').textContent = `Minutos según qué tan arriba del reposo estuvo el pulso. Reposo ${num(carga.reposo)} lpm, máximo ${num(carga.maximo)} lpm${carga.pico ? `, pico del día ${num(carga.pico)} lpm` : ''}.`;
  const reserva = Math.max(20, carga.maximo - carga.reposo);
  const tope = Math.max(1, ...carga.minutos);
  for (let k = ZONAS.length - 1; k >= 0; k--) {
    const li = document.createElement('li');
    const nombre = document.createElement('span'); nombre.className = 'zona-nombre';
    const desde = Math.round(carga.reposo + ZONAS[k].desde * reserva);
    const hasta = k + 1 < ZONAS.length ? Math.round(carga.reposo + ZONAS[k + 1].desde * reserva) - 1 : null;
    const rango = document.createElement('small'); rango.textContent = hasta ? `${desde} a ${hasta} lpm` : `${desde} lpm o más`;
    nombre.append(ZONAS[k].nombre, rango);
    const pista = document.createElement('span');
    const barra = document.createElement('span'); barra.className = 'zona-barra'; barra.style.display = 'block';
    barra.style.width = `${(100 * carga.minutos[k]) / tope}%`;
    if (!carga.minutos[k]) barra.dataset.vacia = '';
    pista.append(barra);
    const min = document.createElement('span'); min.className = 'zona-min'; min.textContent = `${num(carga.minutos[k])} min`;
    li.append(nombre, pista, min);
    ul.append(li);
  }
}

// ─────────────────────────────────── día ────────────────────────────────────

function pintarNotaHistorial() {
  const h = lector && lector.historial;
  const nota = $('dia-historial');
  if (!h || h.fase === 'sin-probar') { nota.textContent = ''; return; }
  nota.textContent = `Historial de la pulsera: ${textoHistorial(h).toLowerCase()}`;
}

async function cargarDia() {
  const turno = ++cargandoDia;
  pintarNotaHistorial();
  pintarBotonesDeDia();
  const desde = dia, hasta = diaSiguiente(dia);
  if (!directo) {
    $('exportar-pulso').href = fuente.rutaExportar('pulso', desde, hasta);
    $('exportar-rr').href = fuente.rutaExportar('rr', desde, hasta);
  }
  for (const g of [$('grafica-dia'), $('grafica-hrv')]) g.style.opacity = '.5';   // conservar el marco mientras llega
  let p, h;
  try {
    [p, h] = await Promise.all([fuente.pulso(desde, hasta, 60), fuente.hrv5(desde, hasta)]);
  } catch (e) {
    if (e instanceof FaltaPin) pedirPin();
    return;
  } finally {
    for (const g of [$('grafica-dia'), $('grafica-hrv')]) g.style.opacity = '';
  }
  if (turno !== cargandoDia) return;      // ya se pidió otro día

  let lecturas = 0, suma = 0, min = Infinity, max = -Infinity;
  for (let i = 0; i < p.t.length; i++) {
    lecturas += p.n[i]; suma += p.prom[i] * p.n[i];
    if (p.min[i] < min) min = p.min[i]; if (p.max[i] > max) max = p.max[i];
  }
  $('dia-min').textContent = lecturas ? num(min) : '—';
  $('dia-prom').textContent = lecturas ? num(suma / lecturas) : '—';
  $('dia-max').textContent = lecturas ? num(max) : '—';
  $('dia-tiempo').textContent = lecturas ? duracion(lecturas * 1000) : '—';
  $('dia-tiempo-nota').textContent = lecturas
    ? `de ${hora(p.t[0])} a ${hora(p.t[p.t.length - 1] + p.paso_ms)}` : 'sin lecturas este día';

  // Mismo eje de tiempo en las dos gráficas: del primer dato al último, con al menos una hora.
  if (lecturas) {
    let a = p.t[0], b = p.t[p.t.length - 1] + p.paso_ms;
    if (b - a < 3600e3) { const c = (a + b) / 2; a = c - 1800e3; b = c + 1800e3; }
    dominioDia = [Math.max(desde, a), Math.min(hasta, b)];
    if (dominioDia[1] - dominioDia[0] < 3600e3) dominioDia = a < desde ? [desde, desde + 3600e3] : [hasta - 3600e3, hasta];
  } else dominioDia = null;

  const medio = p.paso_ms / 2;
  gDia.pintar({ x: p.t.map((t) => t + medio), y: p.prom, min: p.min, max: p.max });

  gHrv.pintar(h);
  $('dia-rmssd').textContent = h.y.length ? num(mediana(h.y)) : '—';
  $('dia-rmssd-nota').textContent = h.y.length
    ? `mediana de ${h.y.length} ${h.y.length === 1 ? 'tramo' : 'tramos'} de 5 min`
    : 'sin tramos de 5 min con suficientes latidos';
}

function moverDia(pasos) {
  dia = pasos < 0 ? diaAnterior(dia) : diaSiguiente(dia);
  if (vista === 'dia') cargarDia(); else cargarResumen();
}
for (const id of ['dia-anterior', 'resumen-anterior']) $(id).addEventListener('click', () => moverDia(-1));
for (const id of ['dia-siguiente', 'resumen-siguiente']) $(id).addEventListener('click', () => moverDia(1));

/** En modo directo los archivos se arman aquí mismo y se entregan con «compartir» o como descarga. */
async function entregarArchivo(nombre, texto) {
  const archivo = new File([texto], nombre, { type: 'text/csv' });
  if (navigator.canShare && navigator.canShare({ files: [archivo] })) {
    try { await navigator.share({ files: [archivo] }); return; } catch (e) { if (e && e.name === 'AbortError') return; }
  }
  const url = URL.createObjectURL(archivo);
  const a = document.createElement('a');
  a.href = url; a.download = nombre;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

for (const [id, tipo] of [['exportar-pulso', 'pulso'], ['exportar-rr', 'rr']]) {
  $(id).addEventListener('click', async (e) => {
    if (!directo) return;                      // con puente es un enlace normal
    e.preventDefault();
    const fecha = new Date(dia - new Date(dia).getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    await entregarArchivo(`noren-${tipo}-${fecha}.csv`, await fuente.csv(tipo, dia, diaSiguiente(dia)));
  });
}

// ───────────────────────────────── pulsera ──────────────────────────────────

const FASES = {
  'iniciando': 'Arrancando…',
  'sin-bluetooth': 'Este navegador no tiene Bluetooth.',
  'sin-elegir': 'Falta elegir cuál pulsera leer.',
  'desconectado': 'Sin conectar.',
  'buscando': 'Buscándola por Bluetooth…',
  'conectando': 'Conectando…',
  'conectado': 'Conectada y mandando lecturas.',
  'error': 'Hubo un problema de Bluetooth; se reintenta solo.',
};

/** Qué pasa con el historial que la pulsera guarda por su cuenta. */
function textoHistorial(h) {
  if (!h) return '—';
  switch (h.fase) {
    case 'bajando': return h.registros ? `Bajando… ${num(h.registros)} segundos` : 'Revisando…';
    case 'al-dia': return totales && totales.historial_hasta ? `Al día hasta las ${hora(totales.historial_hasta)}${inicioDelDia(totales.historial_hasta) === inicioDelDia(Date.now()) ? '' : ` del ${new Date(totales.historial_hasta).toLocaleDateString('es-MX', { day: 'numeric', month: 'short' })}`}` : 'Al día';
    case 'incompleto': return directo ? 'Se bajó una parte; sigue al volver a conectar' : 'Se bajó una parte; sigue en un momento';
    case 'retenido': return 'La pulsera no lo entrega; solo hay pulso en vivo';
    case 'sin-emparejar': return directo ? 'Falta emparejar la pulsera con este aparato' : 'Falta emparejar la pulsera con la computadora';
    case 'error': return h.detalle || 'No se pudo leer';
    default: return 'Aún sin revisar';
  }
}

function fila(dl, termino, valor) {
  const dt = document.createElement('dt'); dt.textContent = termino;
  const dd = document.createElement('dd'); dd.textContent = valor;
  dl.append(dt, dd);
}

function megas(bytes) { return bytes == null ? null : `${num(bytes / 1048576, bytes < 10485760 ? 1 : 0)} MB`; }

async function pintarPulsera() {
  const e = lector || {};
  $('pulsera-nombre').textContent = e.elegido || 'Sin pulsera elegida';
  $('pulsera-fase').textContent = !directo && !enlaceAbierto ? 'Sin conexión con la computadora.'
    : (FASES[e.fase] || '') + (e.fase !== 'conectado' && e.fase !== 'sin-elegir' && e.detalle ? ` ${e.detalle}` : '');
  const dl = $('pulsera-datos');
  dl.textContent = '';
  if (e.elegido) {
    if (e.modelo) fila(dl, 'Modelo', [e.fabricante, e.modelo].filter(Boolean).join(' '));
    if (e.firmware) fila(dl, 'Firmware', e.firmware);
    if (e.hardware) fila(dl, 'Hardware', e.hardware);
    if (e.bateria != null) fila(dl, 'Batería', `${e.bateria} %`);
    if (e.conectado_desde) fila(dl, 'Conectada desde', hora(e.conectado_desde));
    fila(dl, 'Historial de la pulsera', textoHistorial(e.historial));
  }
  const conectada = e.fase === 'conectado';
  $('olvidar').hidden = !e.elegido;
  $('conectar-2').hidden = !directo || conectada || e.fase === 'sin-bluetooth' || e.fase === 'conectando' || e.fase === 'buscando';
  $('desconectar').hidden = !directo || !(conectada || e.fase === 'conectando' || e.fase === 'buscando');
  $('bajar-ahora').hidden = !directo || !conectada || (e.historial && ['bajando', 'sin-emparejar', 'retenido'].includes(e.historial.fase));
  $('tarjeta-candidatos').hidden = directo || Boolean(e.elegido) || !enlaceAbierto;

  const t = $('totales');
  t.textContent = '';
  if (totales) {
    fila(t, directo ? 'Segundos con pulso' : 'Lecturas de pulso', num(totales.lecturas));
    fila(t, 'Intervalos entre latidos', num(totales.intervalos));
    if (totales.del_historial) fila(t, 'Segundos bajados del historial', num(totales.del_historial));
    if (totales.primera) fila(t, 'Primera lectura', fechaYHora(totales.primera));
    if (totales.ultima) fila(t, 'Última lectura', fechaYHora(totales.ultima));
  }
  pintarNube();
  pintarEntrenamiento();
  pintarAlarma();
  pintarMovimiento();
  pintarVersion();
  if (directo && fuente.almacen) {
    const espacio = await fuente.almacen.espacio();
    if (espacio.usado != null) fila(t, 'Espacio usado en este aparato', megas(espacio.usado));
  }
}

function fechaYHora(ms) {
  return `${new Date(ms).toLocaleDateString('es-MX', { day: 'numeric', month: 'short' })}, ${hora(ms)}`;
}

// ───────────────────────────── copia en Google Drive ────────────────────────

const ENCABEZADOS_NUBE = ['fecha', 'registrado_h', 'sueno_h', 'sueno_pct', 'en_cama_h', 'eficiencia_pct', 'despertares', 'siestas_min',
  'sueno_inicio', 'sueno_fin', 'hrv_noche_ms', 'pulso_reposo_lpm', 'temp_piel_c', 'recuperacion_pct', 'carga', 'pasos', 'pulso_pico_lpm',
  ...ZONAS.map((z) => `min_${z.nombre.toLowerCase().replace(' ', '')}`), 'actualizado'];

/** Un renglón por día para la hoja de cálculo de Drive, con lo mismo que muestra el Resumen. */
async function filasParaNube(dias) {
  const redondo = (v, decimales = 1) => (v == null || !Number.isFinite(v) ? '' : Math.round(v * 10 ** decimales) / 10 ** decimales);
  const filas = [];
  for (const d of dias) {
    const { hoy, rec, carga } = await resumenCompleto(d);
    const s = hoy.sueno, n = hoy.noche;
    filas.push([
      fechaLocal(d), redondo(hoy.registradoMin / 60),
      s ? redondo(s.dormidoMin / 60) : '', s ? s.pct : '', s ? redondo(s.enCamaMin / 60) : '', s ? Math.round(s.eficiencia * 100) : '',
      s ? s.despertares : '', s ? s.siestasMin : '', s ? hora(s.inicio) : '', s ? hora(s.fin) : '',
      n ? redondo(n.hrv, 0) : '', n ? redondo(n.pulsoReposo) : '', n ? redondo(n.temp, 2) : '',
      rec.valor ?? '', redondo(carga.valor), hoy.registradoMin ? hoy.pasos : '', carga.pico ?? '',
      ...carga.minutos, `${fechaLocal(Date.now())} ${hora(Date.now())}`,
    ]);
  }
  return { hoja: 'Resumen diario', encabezados: ENCABEZADOS_NUBE, filas };
}

function textoNube(e) {
  switch (e.fase) {
    case 'subiendo':
      if (e.parte === 'crudo') return 'Subiendo los registros completos…';
      return e.total ? `Subiendo el día ${Math.min(e.hechos + 1, e.total)} de ${e.total}…` : 'Revisando…';
    case 'al-dia': return 'Al día';
    case 'error': return 'No se pudo subir';
    default: return 'Lista; todavía no sube nada';
  }
}

function pintarNube() {
  const tarjeta = $('tarjeta-nube');
  if (!tarjeta) return;            // página guardada de una versión anterior, sin esta tarjeta
  tarjeta.hidden = !nube;
  if (!nube) return;
  const e = nube.e, lista = nube.configurada;
  $('nube-form').hidden = lista;
  $('nube-acciones').hidden = !lista;
  const dl = $('nube-datos');
  dl.textContent = '';
  let nota = 'Guarda una copia de cada día en una carpeta de tu Google Drive, con un guion que instalas una sola vez en tu cuenta. Este aparato sigue guardando todo.';
  if (lista) {
    nota = 'Después de cada bajada, lo nuevo se sube a tu Drive: un archivo por día y un renglón por día en la hoja del resumen.';
    fila(dl, 'Estado', textoNube(e));
    if (e.ultima) fila(dl, 'Última subida', fechaYHora(e.ultima));
    fila(dl, 'Días en Drive', num(e.dias));
    if (e.conCrudo || e.crudoBytes) fila(dl, 'Registros completos', e.crudoBytes ? `${megas(e.crudoBytes)} en Drive` : 'Aún nada');
    if (e.fase === 'error' && e.detalle) nota = e.detalle;
  }
  if (errorDeNube) nota = errorDeNube;
  $('nube-nota').textContent = nota;
  const casilla = $('nube-crudo-caja');
  if (casilla) { casilla.hidden = !lista; $('nube-crudo').checked = e.conCrudo; }
  $('nube-subir').disabled = e.fase === 'subiendo';
  for (const [id, url] of [['nube-abrir', e.carpetaUrl], ['nube-hoja', e.libroUrl]]) {
    $(id).hidden = !url;
    if (url) $(id).href = url;
  }
}

$('nube-form')?.addEventListener('submit', async (evento) => {
  evento.preventDefault();
  const boton = $('nube-guardar');
  boton.disabled = true;
  errorDeNube = null;
  $('nube-nota').textContent = 'Probando la conexión con tu guion…';
  try {
    await nube.configurar($('nube-url').value, $('nube-clave').value);
    $('nube-clave').value = '';
    nube.subir();
  } catch (e) {
    errorDeNube = e && e.message ? e.message : String(e);
  }
  boton.disabled = false;
  pintarNube();
});
$('nube-subir')?.addEventListener('click', () => { errorDeNube = null; nube.subir(); });
$('nube-crudo')?.addEventListener('change', async (evento) => {
  await nube.ponerCrudo(evento.target.checked);
  if (evento.target.checked) nube.subir();
});
$('nube-quitar')?.addEventListener('click', async () => {
  if (!confirm('¿Dejar de subir a Drive? Lo que ya está en tu Drive se queda ahí.')) return;
  errorDeNube = null;
  await nube.quitar();
  pintarNube();
});

// ─────────────────────────── alarma y temporizador ──────────────────────────
// La alarma vive en la pulsera: se le manda la hora y ella vibra sola, con o sin teléfono
// cerca, una sola vez. El temporizador es otra alarma, puesta a «ahora más N minutos». Aquí
// solo se recuerda qué se le pidió, para mostrarlo; quien manda es la pulsera.

const CASILLA_ALARMA = 1, CASILLA_TEMPORIZADOR = 2;      // de las seis que tiene la pulsera
let alarmas = { alarma: null, temporizador: null, sono: null, fin: null, intensidad: 100 };      // intensidad: fuerza de la vibración, en %
let mensajeDeAlarma = null;
let ordenEnCurso = false;

async function cargarAlarmas() {
  if (directo && fuente.almacen) alarmas = { ...alarmas, ...(await fuente.almacen.leer('alarmas', {})) };
}
const guardarAlarmas = () => fuente.almacen.poner('alarmas', alarmas).catch(() => {});

function cuando(unix) {
  const ms = unix * 1000, hoy = inicioDelDia(Date.now()), d = inicioDelDia(ms);
  const dia = d === hoy ? 'hoy' : d === diaSiguiente(hoy) ? 'mañana'
    : new Date(ms).toLocaleDateString('es-MX', { weekday: 'short', day: 'numeric', month: 'short' });
  return `${dia} a las ${hora(ms)}`;
}

function enCuanto(segundos) {
  const m = Math.round(segundos / 60);
  return m < 1 ? 'en menos de un minuto' : m < 60 ? `en ${m} min` : `en ${horasYMinutos(m)}`;
}

function pintarAlarma() {
  const tarjeta = $('tarjeta-alarma');
  if (!tarjeta) return;            // página guardada de una versión anterior, sin esta tarjeta
  tarjeta.hidden = !directo || typeof fuente.vibrar !== 'function';
  if (tarjeta.hidden) return;
  const ahora = Date.now() / 1000;
  for (const k of ['alarma', 'temporizador']) {      // lo que ya pasó deja de estar pendiente
    if (alarmas[k] && alarmas[k].unix <= ahora) { alarmas[k] = null; guardarAlarmas(); }
  }
  const conectada = Boolean(lector) && lector.fase === 'conectado';
  const bajando = Boolean(lector && lector.historial) && lector.historial.fase === 'bajando';

  const dl = $('alarma-datos');
  dl.textContent = '';
  const fuerza = (a) => (a.intensidad && a.intensidad !== 100 ? ` · al ${a.intensidad} %` : '');
  fila(dl, 'Alarma', alarmas.alarma ? cuando(alarmas.alarma.unix) + fuerza(alarmas.alarma) : 'Sin alarma');
  fila(dl, 'Temporizador', alarmas.temporizador
    ? `termina a las ${hora(alarmas.temporizador.unix * 1000)} (${enCuanto(alarmas.temporizador.unix - ahora)})${fuerza(alarmas.temporizador)}` : 'Sin temporizador');
  const selector = $('vibracion-fuerza');
  if (selector && document.activeElement !== selector) selector.value = String(alarmas.intensidad);
  if (alarmas.sono) {
    const f = alarmas.fin && alarmas.fin.ts >= alarmas.sono && alarmas.fin.ts - alarmas.sono < 150e3 ? alarmas.fin : null;
    fila(dl, 'Según la pulsera', `sonó el ${fechaYHora(alarmas.sono)}${f ? (f.causa === 2 ? ' y se apagó con doble golpe' : ' y se apagó sola') : ''}`);
  }
  $('alarma-nota').textContent = mensajeDeAlarma || (conectada
    ? 'La alarma se guarda en la pulsera: vibra a esa hora aunque el teléfono no esté cerca, suena una sola vez y se apaga con doble golpe.'
    : 'Conecta la pulsera para poner o quitar alarmas. Las que ya tiene guardadas suenan aunque el teléfono no esté.');
  const libre = conectada && !bajando && !ordenEnCurso && !capturando;
  for (const id of ['alarma-poner', 'temporizador-poner', 'vibrar-probar', 'alarma-quitar', 'temporizador-quitar']) $(id).disabled = !libre;
  $('alarma-quitar').hidden = !alarmas.alarma;
  $('temporizador-quitar').hidden = !alarmas.temporizador;
}

/** Manda una orden a la pulsera y enseña lo que contestó. `accion` devuelve el texto a mostrar. */
async function ordenar(accion) {
  if (ordenEnCurso) return;
  ordenEnCurso = true;
  mensajeDeAlarma = 'Mandando la orden a la pulsera…';
  pintarAlarma();
  try { mensajeDeAlarma = await accion(); } catch (e) { mensajeDeAlarma = e && e.message ? e.message : String(e); }
  ordenEnCurso = false;
  pintarAlarma();
}

$('vibracion-fuerza')?.addEventListener('change', (evento) => {
  const valor = Number(evento.target.value);
  if (![100, 80, 60, 40, 20].includes(valor)) return;
  alarmas.intensidad = valor;
  guardarAlarmas();
});

$('vibrar-probar')?.addEventListener('click', () => ordenar(async () => {
  const r = await fuente.vibrar(2, alarmas.intensidad);
  return r.ok ? `${r.texto} Debió vibrar dos veces, al ${alarmas.intensidad} %.` : r.texto;
}));

$('alarma-poner')?.addEventListener('click', () => ordenar(async () => {
  const [h, m] = ($('alarma-hora').value || '').split(':').map(Number);
  if (!Number.isInteger(h) || !Number.isInteger(m)) return 'Elige una hora para la alarma.';
  const d = new Date();
  d.setHours(h, m, 0, 0);
  if (d.getTime() < Date.now() + 60e3) d.setDate(d.getDate() + 1);       // esa hora ya pasó hoy: es para mañana
  const unix = Math.floor(d.getTime() / 1000);
  const r = await fuente.ponerAlarma(CASILLA_ALARMA, unix, alarmas.intensidad);
  if (!r.ok) return r.texto;
  alarmas.alarma = { unix, intensidad: alarmas.intensidad };
  await guardarAlarmas();
  return `La pulsera guardó la alarma para ${cuando(unix)}.`;
}));

$('temporizador-poner')?.addEventListener('click', () => ordenar(async () => {
  const minutos = Number($('temporizador-min').value);
  if (!Number.isInteger(minutos) || minutos < 1 || minutos > 720) return 'El temporizador va de 1 a 720 minutos.';
  const unix = Math.floor(Date.now() / 1000) + minutos * 60;
  const r = await fuente.ponerAlarma(CASILLA_TEMPORIZADOR, unix, alarmas.intensidad);
  if (!r.ok) return r.texto;
  alarmas.temporizador = { unix, intensidad: alarmas.intensidad };
  await guardarAlarmas();
  return `La pulsera guardó el temporizador: vibra a las ${hora(unix * 1000)}.`;
}));

for (const [id, clave, casilla, nombre] of [['alarma-quitar', 'alarma', CASILLA_ALARMA, 'la alarma'], ['temporizador-quitar', 'temporizador', CASILLA_TEMPORIZADOR, 'el temporizador']]) {
  $(id)?.addEventListener('click', () => ordenar(async () => {
    const r = await fuente.quitarAlarma(casilla);
    if (!r.ok) return r.texto;
    alarmas[clave] = null;
    await guardarAlarmas();
    return `La pulsera borró ${nombre}.`;
  }));
}

/** La pulsera avisa cuando una alarma suena y cuando deja de vibrar (en vivo o al bajar el historial). */
function alAvisoDeLaPulsera(aviso) {
  if (aviso.id === 57 && !(alarmas.sono > aviso.ts)) { alarmas.sono = aviso.ts; mensajeDeAlarma = null; }
  else if (aviso.id === 100 && !(alarmas.fin && alarmas.fin.ts > aviso.ts)) alarmas.fin = { ts: aviso.ts, causa: aviso.causa };
  else return;
  guardarAlarmas();
  if (vista === 'pulsera') pintarAlarma();
}

// ─────────────────────────── entrenamiento (en pruebas) ──────────────────────────
// «Iniciar entrenamiento» le pide a la pulsera que guarde la señal completa de movimiento
// (100 muestras por segundo) en su memoria mientras dure; «Terminar» la manda a parar, lo
// comprueba y baja el historial, que es donde viene lo grabado. Quien manda es la pulsera:
// aquí se enseña lo que contestó, sin dar nada por hecho.

let mensajeDeEntrenamiento = null;

function duracionCorta(ms) {
  const m = Math.max(0, Math.round(ms / 60000));
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}

function senalDeEntrenamiento(a) {
  if (!a) return 'sin datos';
  if (a.graba) return a.enVivo ? 'grabando: llega la señal completa' : 'grabando: la memoria se llena más rápido';
  return a.aceptadas ? 'la pulsera aceptó, pero no pude comprobar que grabe' : 'la pulsera no aceptó: se guarda lo de siempre';
}

function pintarEntrenamiento() {
  const tarjeta = $('tarjeta-entrenamiento');
  if (!tarjeta) return;            // página guardada de una versión anterior, sin esta tarjeta
  tarjeta.hidden = !directo || typeof fuente.iniciarEntrenamiento !== 'function';
  if (tarjeta.hidden) return;
  const e = fuente.ent || {};
  const conectada = Boolean(lector) && lector.fase === 'conectado';
  const dl = $('entrenamiento-datos');
  dl.textContent = '';
  if (e.activo) {
    fila(dl, 'En curso desde', `${hora(e.inicio)} · ${duracionCorta(Date.now() - e.inicio)}`);
    fila(dl, 'Señal completa', senalDeEntrenamiento(e.arranque));
  } else if (e.fin) {
    fila(dl, 'Último', `${fechaYHora(e.inicio)} · ${duracionCorta(e.fin - e.inicio)}`);
    fila(dl, 'Señal completa', senalDeEntrenamiento(e.arranque));
    fila(dl, 'Paro', e.paro && e.paro.confirmado ? 'confirmado' : 'SIN CONFIRMAR');
  }
  $('entrenamiento-nota').textContent = mensajeDeEntrenamiento || (e.activo
    ? (conectada ? 'Entrenamiento en curso. Puedes cerrar la app y alejarte del teléfono. Al terminar, vuelve a conectar y toca Terminar.' : 'Entrenamiento en curso. Conecta la pulsera para terminarlo.')
    : conectada ? 'Tócalo antes de empezar: le pide a la pulsera que guarde la señal completa de movimiento (100 muestras por segundo) mientras entrenas. Al terminar toca Terminar y deja la app abierta mientras baja el historial. Es una prueba: no se había hecho en tu pulsera.'
      : 'Conecta la pulsera para iniciar un entrenamiento.');
  const libre = conectada && !ordenEnCurso && !capturando;
  $('entrenamiento-iniciar').hidden = Boolean(e.activo);
  $('entrenamiento-iniciar').disabled = !libre;
  $('entrenamiento-terminar').hidden = !e.activo;
  $('entrenamiento-terminar').disabled = !libre;
  $('entrenamiento-parar').hidden = Boolean(e.activo) || !(e.fin && e.paro && !e.paro.confirmado);
  $('entrenamiento-parar').disabled = !libre;
}

/** Manda una orden de entrenamiento y enseña lo que pasó. `accion(avisar)` devuelve el texto final. */
async function ordenDeEntrenamiento(inicial, accion) {
  if (!fuente || capturando || ordenEnCurso) return;
  capturando = true;
  mensajeDeEntrenamiento = inicial;
  pintarEntrenamiento(); pintarAlarma(); pintarMovimiento();
  const avisar = (a) => {
    mensajeDeEntrenamiento = a.fase === 'pidiendo' ? 'Avisando a la pulsera…'
      : a.fase === 'comprobando' ? 'La pulsera contestó. Comprobando que esté grabando: tarda unos 12 segundos, no cierres la app.'
        : 'Mandando parar y comprobando. Tarda unos 15 segundos; no cierres la app.';
    $('entrenamiento-nota').textContent = mensajeDeEntrenamiento;
  };
  try { mensajeDeEntrenamiento = await accion(avisar); } catch (e) { mensajeDeEntrenamiento = e && e.message ? e.message : String(e); }
  capturando = false;
  pintarEntrenamiento(); pintarAlarma(); pintarMovimiento();
}

$('entrenamiento-iniciar')?.addEventListener('click', () => ordenDeEntrenamiento('Avisando a la pulsera…', async (avisar) => {
  const a = (await fuente.iniciarEntrenamiento(avisar)).arranque;
  if (a.graba) return 'Entrenamiento iniciado: la pulsera está guardando la señal completa. Ya puedes irte; al terminar, toca Terminar.';
  if (a.aceptadas) return 'Entrenamiento iniciado. La pulsera aceptó las órdenes, pero no pude comprobar que esté guardando la señal completa; se sabrá al bajar el historial.';
  return 'Entrenamiento iniciado, pero la pulsera no aceptó guardar la señal completa. Se guarda lo de siempre: un registro por segundo.';
}));

$('entrenamiento-terminar')?.addEventListener('click', () => ordenDeEntrenamiento('Mandando parar y comprobando. Tarda unos 15 segundos; no cierres la app.', async (avisar) => {
  const e = await fuente.terminarEntrenamiento(avisar);
  return e.paro.confirmado ? 'Entrenamiento terminado y paro confirmado. Deja la app abierta mientras baja el historial: ahí viene lo grabado.'
    : 'Entrenamiento terminado, pero el paro NO quedó confirmado. Toca «Mandar parar otra vez».';
}));

$('entrenamiento-parar')?.addEventListener('click', () => ordenDeEntrenamiento('Mandando parar otra vez…', async () => {
  const paro = await fuente.repetirParo();
  return paro.confirmado ? 'El paro quedó confirmado.' : 'El paro sigue sin confirmarse. Vuelve a intentarlo en un momento.';
}));

setInterval(() => { if (vista === 'pulsera' && fuente && fuente.ent && fuente.ent.activo && !capturando) pintarEntrenamiento(); }, 30e3);

// ─────────────────── señal completa de movimiento (en pruebas) ───────────────────
// La pulsera mide a 100 muestras por segundo pero solo guarda un resumen por segundo. Aquí
// se le piden unos segundos de la señal completa del acelerómetro y del giroscopio. Lo
// delicado es el paro: si se pierde, la pulsera sigue mandando. Por eso la tarjeta dice
// siempre si el paro quedó confirmado y deja mandarlo otra vez.

const SEGUNDOS_DE_CAPTURA = 15;
const RESPUESTAS_DE_MOVIMIENTO = { 0: 'rechazó la orden', 1: 'aceptó la orden', 2: 'dejó la orden en curso', 3: 'dice que no admite esta orden' };
let movimiento = null;             // última captura: {respuesta, resumen, paro, guardado, cuando, ...}
let mensajeDeMovimiento = null;
let capturando = false;
let gMovimiento = null, movimientoGraficado = null;

async function cargarMovimiento() {
  if (directo && fuente.almacen) movimiento = await fuente.almacen.leer('movimiento', null);
}
const guardarMovimiento = () => fuente.almacen.poner('movimiento', movimiento).catch(() => {});

function textoDeParo(m) {
  if (!m.paro) return 'no se llegó a mandar';
  if (m.paro.confirmado) return `confirmado: ${m.resumen && m.resumen.segundos ? 'la señal dejó de llegar' : 'no llega ninguna señal'}${m.paro.intentos > 1 ? ` (al intento ${m.paro.intentos})` : ''}`;
  if (m.cortada) return 'sin confirmar: se perdió la conexión';
  return 'SIN CONFIRMAR: la señal seguía llegando';
}

/** Lo que pasó, en una frase, para la nota de la tarjeta. */
function conclusionDeMovimiento(m) {
  const r = m.resumen || {};
  const paro = m.paro && m.paro.confirmado ? 'El paro quedó confirmado.'
    : m.cortada ? 'Se perdió la conexión antes de confirmar el paro: vuelve a conectar y, si la señal sigue, la app la apaga sola.'
      : 'El paro NO quedó confirmado: toca «Mandar parar otra vez».';
  if (r.segundos) return `Llegaron ${r.segundos} s de señal. ${paro}`;
  if (m.error) return `No se pudo capturar: ${m.error} ${paro}`;
  if (m.respuesta === 1) {
    return m.conSesion
      ? `La pulsera aceptó las órdenes pero no mandó ninguna señal. Puede que sin membresía no la entregue. ${paro}`
      : `La pulsera aceptó la orden pero no mandó ninguna señal. Puede que haga falta abrir antes una sesión de captura. ${paro}`;
  }
  if (m.respuesta == null) return `La pulsera no contestó a la orden y no mandó señal. ${paro}`;
  return `La pulsera ${RESPUESTAS_DE_MOVIMIENTO[m.respuesta] || `contestó ${m.respuesta}`} y no mandó señal. ${paro}`;
}

function pintarMovimiento() {
  const tarjeta = $('tarjeta-movimiento');
  if (!tarjeta) return;            // página guardada de una versión anterior, sin esta tarjeta
  tarjeta.hidden = !directo || !PRUEBAS || typeof fuente.capturarMovimiento !== 'function';
  if (tarjeta.hidden) return;
  const conectada = Boolean(lector) && lector.fase === 'conectado';
  const bajando = Boolean(lector && lector.historial) && lector.historial.fase === 'bajando';
  const m = movimiento;
  const r = (m && m.resumen) || {};

  const dl = $('movimiento-datos');
  dl.textContent = '';
  if (m) {
    fila(dl, m.suelta ? 'Último aviso' : 'Última captura', fechaYHora(m.cuando));
    if (!m.suelta) {
      if (m.conSesion) fila(dl, 'Sesión de captura', m.sesion == null ? 'la pulsera no contestó' : `la pulsera ${RESPUESTAS_DE_MOVIMIENTO[m.sesion] || `contestó ${m.sesion}`}`);
      fila(dl, 'Envío en vivo', m.respuesta == null ? 'la pulsera no contestó' : `la pulsera ${RESPUESTAS_DE_MOVIMIENTO[m.respuesta] || `contestó ${m.respuesta}`}`);
      fila(dl, 'Señal recibida', r.segundos ? `${r.segundos} s` : 'ninguna');
      if (r.segundos) {
        fila(dl, 'Acelerómetro', `${num(r.muestrasAcel)} muestras · ${num(r.tamanoMedio, 2)} g de tamaño medio`);
        fila(dl, 'Giroscopio', r.muestrasGiro ? `${num(r.muestrasGiro)} muestras · hasta ${num(r.giroMaximo)} grados por segundo` : 'sin muestras');
      }
    }
    fila(dl, 'Paro', textoDeParo(m));
    if (m.guardado) fila(dl, 'Guardado', `${num(m.guardado.bytes / 1024)} kB en este aparato${nube && nube.configurada ? '; se copia a Drive' : ''}`);
  }
  $('movimiento-nota').textContent = mensajeDeMovimiento || (conectada
    ? `Le pide a la pulsera ${SEGUNDOS_DE_CAPTURA} segundos de la señal completa del acelerómetro y del giroscopio (100 muestras por segundo), la guarda y la manda a parar. Hazlo con la pulsera puesta y el teléfono cerca, y no cierres la app hasta que diga que el paro quedó confirmado.`
    : 'Conecta la pulsera para pedirle la señal completa de movimiento.');

  const libre = conectada && !bajando && !ordenEnCurso && !capturando;
  $('movimiento-capturar').disabled = !libre;
  // El segundo intento solo se ofrece cuando el primero fue aceptado y no llegó nada.
  const sinSenal = Boolean(m) && !m.suelta && !m.conSesion && m.respuesta === 1 && !r.segundos && Boolean(m.paro && m.paro.confirmado);
  $('movimiento-sesion').hidden = !sinSenal;
  $('movimiento-sesion').disabled = !libre;
  $('movimiento-parar').hidden = !(m && m.paro && !m.paro.confirmado);
  $('movimiento-parar').disabled = !libre;

  const serie = r.serie;
  const hay = Boolean(serie && serie.t && serie.t.length);
  $('movimiento-vista').hidden = !hay;
  if (hay && movimientoGraficado !== m.cuando) {
    if (!gMovimiento) {
      gMovimiento = crearGrafica($('movimiento-grafica'), {
        alto: 170, nombre: 'Tamaño de la aceleración', unidad: 'g', decimales: 2, rangoMinimo: 0.4, huecoMs: 1500, segundos: true,
        vacio: 'Sin señal.',
        tabla: (d) => ({ columnas: ['Hora', 'Tamaño (g)'], filas: d.x.filter((_, i) => i % 10 === 0).map((x, k) => [hora(x, true), num(d.y[k * 10], 2)]) }),
      });
    }
    gMovimiento.pintar({ x: serie.t, y: serie.tamano });
    movimientoGraficado = m.cuando;
  }
}

async function capturarMovimiento(conSesion) {
  if (!fuente || capturando || ordenEnCurso) return;
  capturando = true;
  mensajeDeMovimiento = 'Pidiendo la señal a la pulsera…';
  pintarMovimiento(); pintarAlarma();
  try {
    movimiento = await fuente.capturarMovimiento(SEGUNDOS_DE_CAPTURA, (a) => {
      mensajeDeMovimiento = a.fase === 'pidiendo' ? 'Pidiendo la señal a la pulsera…'
        : a.fase === 'capturando' ? (a.tramas ? `Capturando: llegaron ${a.tramas} s, faltan ${a.resto}. No cierres la app.` : 'La pulsera contestó; esperando a que llegue la señal…')
          : 'Mandando parar y comprobando que la señal deje de llegar. Tarda unos 15 segundos; no cierres la app.';
      $('movimiento-nota').textContent = mensajeDeMovimiento;
    }, conSesion);
    mensajeDeMovimiento = conclusionDeMovimiento(movimiento);
    if (movimiento.guardado && nube && nube.configurada) nube.subir();
  } catch (e) {
    mensajeDeMovimiento = e && e.message ? e.message : String(e);
  }
  capturando = false;
  pintarMovimiento(); pintarAlarma();
}

$('movimiento-capturar')?.addEventListener('click', () => capturarMovimiento(false));
$('movimiento-sesion')?.addEventListener('click', () => capturarMovimiento(true));

$('movimiento-parar')?.addEventListener('click', async () => {
  if (!fuente || capturando || ordenEnCurso) return;
  capturando = true;
  mensajeDeMovimiento = 'Mandando parar y comprobando que la señal deje de llegar…';
  pintarMovimiento(); pintarAlarma();
  try {
    const paro = await fuente.pararMovimiento();
    movimiento = { ...(movimiento || { suelta: true, cuando: Date.now() }), paro, cortada: false };
    await guardarMovimiento();
    mensajeDeMovimiento = paro.confirmado ? 'El paro quedó confirmado: la señal dejó de llegar.' : 'El paro sigue sin confirmarse. Aleja el teléfono un momento, vuelve a conectar e inténtalo otra vez.';
  } catch (e) {
    mensajeDeMovimiento = e && e.message ? e.message : String(e);
  }
  capturando = false;
  pintarMovimiento(); pintarAlarma();
});

/** La pulsera estaba mandando señal sin que nadie se la pidiera y la app la mandó a parar. */
function alMovimientoSuelto(aviso) {
  movimiento = { ...(movimiento || { suelta: true }), cuando: movimiento && !movimiento.suelta ? movimiento.cuando : aviso.ts, paro: aviso.paro, cortada: false };
  guardarMovimiento();
  mensajeDeMovimiento = aviso.paro.confirmado
    ? 'La pulsera estaba mandando señal sin que se la pidieran (quedó encendida de antes). La app la mandó a parar y el paro quedó confirmado.'
    : 'La pulsera está mandando señal sin que se la pidan y el paro NO quedó confirmado. Toca «Mandar parar otra vez».';
  if (vista === 'pulsera') pintarMovimiento();
}

function pintarCandidatos(candidatos) {
  const ul = $('candidatos');
  ul.textContent = '';
  for (const c of candidatos) {
    const li = document.createElement('li');
    const boton = document.createElement('button');
    boton.type = 'button';
    const nombre = document.createElement('strong'); nombre.textContent = c.nombre;
    const senal = document.createElement('small');
    senal.textContent = c.senal > -65 ? 'señal fuerte' : c.senal > -80 ? 'señal media' : 'señal débil (lejos)';
    boton.append(nombre, senal);
    boton.addEventListener('click', async () => {
      if (!confirm(`¿Leer «${c.nombre}»? Confirma que es tu pulsera y no la de otra persona.`)) return;
      try { await fuente.elegir(c.nombre); } catch (e) { if (e instanceof FaltaPin) pedirPin(); else alert('No se pudo elegir. Intenta de nuevo.'); }
    });
    li.append(boton); ul.append(li);
  }
}

async function refrescarPulsera() {
  try {
    const e = await fuente.estado();
    lector = e.estado; totales = e.totales; desfase = e.ahora - Date.now();
    if (!directo && !lector.elegido) pintarCandidatos((await fuente.dispositivos()).candidatos);
  } catch (e) { if (e instanceof FaltaPin) pedirPin(); }
  pintarPulsera(); pintarEnlace();
}

$('olvidar').addEventListener('click', async () => {
  if (!confirm('¿Dejar de leer esta pulsera? Lo ya guardado se conserva.')) return;
  try { if (directo) await fuente.olvidar(); else await fuente.elegir(null); } catch (e) { if (e instanceof FaltaPin) pedirPin(); }
  refrescarPulsera();
});
$('conectar').addEventListener('click', conectar);
$('conectar-2').addEventListener('click', conectar);
$('desconectar').addEventListener('click', async () => { await fuente.desconectar(); refrescarPulsera(); });
$('bajar-ahora').addEventListener('click', () => fuente.bajarAhora());

// ───────────────────────────── versión de la app ────────────────────────────
// El navegador puede quedarse con una copia vieja de la app. Aquí se compara el sello con
// que se cargó este código contra el de la versión publicada, y se ofrece traer la nueva.

const VERSION = versionEnUso(import.meta.url);
let versionNueva = null;        // el sello publicado, cuando no es el que está corriendo
let notaDeVersion = null;
let ultimaBusqueda = 0;

async function buscarActualizacion(aMano = false) {
  ultimaBusqueda = Date.now();
  if (aMano) { notaDeVersion = 'Buscando…'; pintarVersion(); }
  try {
    const publicada = await versionPublicada();
    versionNueva = publicada !== VERSION ? publicada : null;
    notaDeVersion = !versionNueva && aMano ? 'Ya tienes la versión más reciente.' : null;
  } catch (e) {
    notaDeVersion = aMano ? `No se pudo comprobar (${e && e.message ? e.message : e}). Revisa tu conexión a internet.` : null;
  }
  pintarVersion();
}

function pintarVersion() {
  const franja = $('franja-version');
  if (!franja) return;            // página guardada de una versión anterior, sin esto
  franja.hidden = !versionNueva;
  const dl = $('version-datos');
  dl.textContent = '';
  fila(dl, 'En este aparato', textoDeVersion(VERSION));
  if (versionNueva) fila(dl, 'Publicada', textoDeVersion(versionNueva));
  $('version-nota').textContent = notaDeVersion || (versionNueva
    ? 'Hay una versión nueva. Al actualizar, la app se recarga y hay que volver a tocar Conectar; lo guardado no se pierde.'
    : 'La app se baja de internet al abrirla, pero el navegador a veces se queda con una copia anterior.');
  $('version-actualizar').hidden = !versionNueva;
}

function actualizar() {
  if (lector && lector.historial && lector.historial.fase === 'bajando') {
    notaDeVersion = 'Espera a que termine la bajada del historial y vuelve a tocar Actualizar.';
    pintarVersion();
    if (vista !== 'pulsera') mostrarVista('pulsera');
    return;
  }
  location.replace(direccionActualizada(location.href, versionNueva || String(Date.now())));
}

$('version-buscar')?.addEventListener('click', () => buscarActualizacion(true));
$('version-actualizar')?.addEventListener('click', actualizar);
$('actualizar-franja')?.addEventListener('click', actualizar);

function pintarModo() {
  const tarjeta = $('tarjeta-modo');
  tarjeta.hidden = DEMO || !hayPuenteCerca;        // sin puente a la vista no hay nada que elegir
  if (tarjeta.hidden) return;
  $('modo-nota').textContent = directo
    ? 'Ahora lee la pulsera con el Bluetooth de este aparato y guarda los datos aquí.'
    : 'Ahora lee lo que guarda el puente de la computadora.';
  $('cambiar-modo').textContent = directo ? 'Usar el puente de la computadora' : 'Leer la pulsera con este aparato';
}
$('cambiar-modo').addEventListener('click', () => {
  try { localStorage.setItem('noren-modo', directo ? 'puente' : 'directo'); } catch { /* sin almacenamiento */ }
  location.replace(location.pathname);
});

// ───────────────────────────────── pestañas ─────────────────────────────────

function mostrarVista(nombre) {
  vista = nombre;
  for (const seccion of document.querySelectorAll('.vista')) seccion.hidden = seccion.id !== `vista-${nombre}`;
  for (const boton of document.querySelectorAll('.pestanas button')) {
    if (boton.dataset.vista === nombre) boton.setAttribute('aria-current', 'page'); else boton.removeAttribute('aria-current');
  }
  window.scrollTo(0, 0);
  if (nombre === 'resumen') cargarResumen();
  if (nombre === 'ahora') pintarAhora();
  if (nombre === 'dia') cargarDia();
  if (nombre === 'pulsera') refrescarPulsera();
}
for (const boton of document.querySelectorAll('.pestanas button')) {
  boton.addEventListener('click', () => mostrarVista(boton.dataset.vista));
}

// ─────────────────────────────────── PIN ────────────────────────────────────

function pedirPin() {
  if (directo || !$('capa-pin').hidden) return;
  fuente.detener();
  $('capa-pin').hidden = false;
  $('pin-error').hidden = true;
  $('pin').value = '';
  $('pin').focus();
}

$('form-pin').addEventListener('submit', async (e) => {
  e.preventDefault();
  const error = $('pin-error');
  let resultado;
  try { resultado = await fuente.entrar($('pin').value.trim()); } catch { resultado = 'red'; }
  if (resultado === 'ok') { $('capa-pin').hidden = true; cargar(); return; }
  error.textContent = resultado === 'espera' ? 'Demasiados intentos. Espera unos minutos.'
    : resultado === 'red' ? 'No hay conexión con la computadora.' : 'Ese PIN no es. Revisa la ventana del puente.';
  error.hidden = false;
  $('pin').select();
});

// ───────────────────────────── eventos de la fuente ─────────────────────────

/** Lo recién bajado cambia el resumen, el día, los totales y la gráfica en vivo. */
function alTerminarBajada() {
  resumenes.clear();
  fuente.estado().then((r) => { totales = r.totales; }).catch(() => {}).finally(() => {
    if (vista === 'resumen') cargarResumen();
    if (vista === 'dia') cargarDia();
    if (vista === 'pulsera') pintarPulsera();
    cargarRecientes().then(() => { if (vista === 'ahora') pintarAhora(); }).catch(() => {});
    if (nube && nube.configurada) nube.subir();          // la copia a Drive, con los totales ya al día
  });
}

function escucharFuente() {
  fuente.addEventListener('pulso', (e) => { agregarLectura(e.detail); if (lector) lector.ultima = e.detail; if (vista === 'ahora') pintarAhora(); });
  fuente.addEventListener('bateria', (e) => { if (lector) lector.bateria = e.detail.pct; pintarEnlace(); if (vista === 'pulsera') pintarPulsera(); });
  fuente.addEventListener('estado', (e) => {
    // La fuente directa manda siempre el mismo objeto, así que lo anterior se guarda aparte.
    const faseAntes = historialVisto.fase, registrosAntes = historialVisto.registros;
    lector = e.detail.estado;
    if (e.detail.ahora) desfase = e.detail.ahora - Date.now();
    pintarEnlace();
    const h = lector.historial || {};
    historialVisto = { fase: h.fase || null, registros: h.registros || 0 };
    if (faseAntes === 'bajando' && h.fase !== 'bajando') {
      if (h.registros || registrosAntes) alTerminarBajada();
      else if (vista === 'pulsera') pintarPulsera();
      if (vista === 'dia') pintarNotaHistorial();
      return;
    }
    if (vista === 'dia') pintarNotaHistorial();
    if (vista === 'pulsera') pintarPulsera();
    if (vista === 'ahora') pintarAhora();
  });
  fuente.addEventListener('aviso', (e) => alAvisoDeLaPulsera(e.detail));
  fuente.addEventListener('movimiento', (e) => alMovimientoSuelto(e.detail));
  fuente.addEventListener('entrenamiento', () => { if (vista === 'pulsera') pintarEntrenamiento(); });
  fuente.addEventListener('candidatos', (e) => { if (vista === 'pulsera' && lector && !lector.elegido) pintarCandidatos(e.detail.candidatos); });
  fuente.addEventListener('enlace', async (e) => {
    enlaceAbierto = e.detail.abierto;
    pintarEnlace();
    if (enlaceAbierto) { try { await cargarRecientes(); } catch (err) { if (err instanceof FaltaPin) pedirPin(); } }
    if (vista === 'ahora') pintarAhora();
    if (vista === 'pulsera') pintarPulsera();
  });
  fuente.addEventListener('sin-enlace', async () => {
    // No abrió: o el puente está apagado, o falta el PIN.
    try { await fuente.estado(); } catch (err) { if (err instanceof FaltaPin) pedirPin(); }
  });
}

// ─────────────────────────────────── arranque ───────────────────────────────

/** ¿Esta página viene de un puente que responde? (200 = sí; 401 = sí, pide PIN). */
async function buscarPuente() {
  const control = new AbortController();
  const reloj = setTimeout(() => control.abort(), 2500);
  try {
    const r = await fetch('/api/estado', { cache: 'no-store', credentials: 'same-origin', signal: control.signal });
    return r.status === 401 || (r.ok && (r.headers.get('content-type') || '').includes('json'));
  } catch { return false; } finally { clearTimeout(reloj); }
}

async function elegirFuente() {
  const confirmar = async (nombre) => confirm(`¿Leer «${nombre}»? Confirma que es tu pulsera y no la de otra persona.`);
  if (DEMO) {
    const { BluetoothSimulado } = await import('./simulada.js?v=20261228-1706');
    // ?demo=1&pide-sesion: la pulsera simulada solo manda la señal de movimiento si antes se le abre una sesión de captura
    const simulada = new BluetoothSimulado({ dias: 5, porTramo: 600, pedazo: 4096, recordar: 'noren-demo-pulsera', pideSesion: parametros.has('pide-sesion') });
    return Directo.crear({ bluetooth: simulada, base: 'noren-demo' });
  }
  hayPuenteCerca = await buscarPuente();
  let pedido = parametros.get('modo');
  if (!pedido) { try { pedido = localStorage.getItem('noren-modo'); } catch { /* sin almacenamiento */ } }
  if (hayPuenteCerca && pedido !== 'directo') return new Puente();
  // ?mirar=1: prueba la bajada sin confirmarle nada a la pulsera, que conserva su historial.
  return Directo.crear({ confirmar, soloMirar: parametros.has('mirar') });
}

async function cargar() {
  try {
    const e = await fuente.estado();
    lector = e.estado; totales = e.totales; desfase = e.ahora - Date.now();
    await cargarRecientes();
  } catch (err) {
    if (err instanceof FaltaPin) { pedirPin(); return; }
  }
  fuente.escuchar();
  pintarEnlace();
  pintarModo();
  mostrarVista(vista);
}

async function arrancar() {
  prepararAjustes();
  $('franja-demo').hidden = !DEMO;
  try {
    fuente = await elegirFuente();
  } catch (e) {
    $('conectar-titulo').textContent = 'No se pudo abrir el almacén de este aparato';
    $('conectar-nota').textContent = `${e && e.message ? e.message : e}. Si estás en navegación privada, prueba en una ventana normal.`;
    $('tarjeta-conectar').hidden = false;
    return;
  }
  directo = fuente.modo === 'directo';
  document.body.dataset.fuente = fuente.modo;
  // La copia a Drive solo tiene sentido con datos propios: en la demostración no se ofrece
  // (salvo en desarrollo, donde se prueba contra un guion simulado en esta computadora).
  if (directo && !parametros.has('mirar') && (!DEMO || EN_ESTA_COMPU)) {
    nube = new Nube({
      almacen: fuente.almacen, resumir: filasParaNube, calculo: VERSION_DEL_CALCULO,
      direccionValida: (u) => esDireccionDeGuion(u) || (EN_ESTA_COMPU && /^http:\/\/localhost:\d+\//.test(u)),
    });
    await nube.cargar();
    nube.addEventListener('estado', () => { if (vista === 'pulsera') pintarNube(); });
  }
  await cargarAlarmas();
  await cargarMovimiento();
  escucharFuente();
  await cargar();
  if (DEMO) conectar();
  buscarActualizacion();
}

setInterval(() => {
  if (document.hidden || !fuente) return;
  if (vista === 'ahora') pintarAhora();
}, 1000);

setInterval(() => {
  if (document.hidden || !fuente) return;
  const hoy = dia === inicioDelDia(Date.now());
  if (vista === 'dia' && hoy) cargarDia();
  if (vista === 'resumen' && hoy && !directo) { resumenes.delete(dia); cargarResumen(); }
  if (vista === 'pulsera') refrescarPulsera();
}, 30000);

setInterval(() => {      // con puente, mientras se elige pulsera, la lista se refresca seguido
  if (!document.hidden && fuente && !directo && vista === 'pulsera' && lector && !lector.elegido) refrescarPulsera();
}, 4000);

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && Date.now() - ultimaBusqueda > 10 * 60e3) buscarActualizacion();      // al volver a la app
  if (document.hidden || !fuente || !$('capa-pin').hidden) return;
  fuente.escuchar();
  if (directo || enlaceAbierto) cargarRecientes().then(() => { if (vista === 'ahora') pintarAhora(); }).catch(() => {});
});

arrancar();
