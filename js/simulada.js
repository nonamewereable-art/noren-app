// Pulsera simulada: se comporta como una WHOOP 5.0 vista desde Web Bluetooth, con datos
// INVENTADOS. Sirve para probar la app completa (conexión, bajada de historial, resumen)
// sin tocar una pulsera real ni los datos de nadie.
//
// Se usa en las pruebas (pruebas/prueba-directo.html) y en el modo demostración (?demo=1).

import * as w from './whoop5.js?v=20261228-1706';

const ORIGEN = 1_700_000_000;        // de aquí se cuentan las «páginas» de la memoria
const PAGINAS = 131072;
const NOMBRE = 'Pulsera simulada';

/** Número entre 0 y 1 que depende solo de `n`: mismo segundo, mismo dato. */
function azar(n) {
  let x = Math.imul((n | 0) ^ 0x9E3779B9, 0x85EBCA6B);
  x ^= x >>> 13; x = Math.imul(x, 0xC2B2AE35); x ^= x >>> 16;
  return (x >>> 0) / 4294967296;
}

/** Qué mediría la pulsera en el segundo `t` (Unix). null = no la traía puesta. */
export function fisiologia(t) {
  const d = new Date(t * 1000);
  const hora = d.getHours() + d.getMinutes() / 60 + d.getSeconds() / 3600;
  const dia = Math.floor((t - d.getTimezoneOffset() * 60) / 86400);
  const noche = hora >= 12 ? dia : dia - 1;
  const ruido = azar(t) - 0.5;

  if (hora >= 7.84 && hora < 8.08) return null;                         // regadera: sin pulsera

  const seDuerme = 23.25 + azar(noche * 7) * 1.0;                       // entre 23:15 y 00:15
  const despierta = 6.5 + azar(noche * 13) * 1.25;                      // entre 06:30 y 07:45
  const enCama = hora >= 12 ? hora >= seDuerme : (hora + 24 >= seDuerme && hora < despierta);
  const desvelo = noche % 2 === 1 && hora >= 3.1 && hora < 3.2;         // unos minutos despierto
  // Como la pulsera real: tras moverse marca «despierto en la noche» (3) y tarda 15 minutos
  // quieta en volver a marcar dormido; antes de dormir pasa unos 11 minutos en «quieto» (1),
  // y al levantarse sigue unos 10 minutos en 3 antes de marcar despierto (0).
  const marcaDespierto = noche % 2 === 1 && hora >= 3.1 && hora < 3.45;
  const horaDeNoche = hora >= 12 ? hora : hora + 24;
  const quieto = horaDeNoche >= seDuerme - 0.19 && horaDeNoche < seDuerme;
  const recienLevantado = hora < 12 && hora >= despierta && hora < despierta + 0.17;
  if (enCama && !desvelo) {
    const pulso = Math.round(52 + (azar(noche * 31) - 0.5) * 6 + 4 * Math.sin(t / 2400) + ruido * 2);
    const amplitud = 25 + azar(noche * 17) * 35;                        // respiración: sube y baja el intervalo
    const rr = Math.round(60000 / pulso + amplitud * Math.sin((2 * Math.PI * t) / 4) + ruido * 12);
    return { pulso, rr: [rr], movimiento: 0.002 + Math.abs(ruido) * 0.004, pasos: 0, actividad: 0,
      temp: 33.4 + (azar(noche * 5) - 0.5) * 0.6 + 0.3 * Math.sin(t / 5000), estado: marcaDespierto ? 3 : 2 };
  }

  const entrena = dia % 2 === 0 && hora >= 18 && hora < 18.75;
  const camina = !entrena && !enCama && azar(Math.floor(t / 600) * 3 + 1) < 0.15;
  let pulso, movimiento, pasos = 0, actividad = 0;
  if (entrena) {
    const avance = Math.min(1, (hora - 18) / 0.12);
    pulso = Math.round(95 + 55 * avance + 8 * Math.sin(t / 120) + ruido * 4);
    movimiento = 0.8 + ruido * 0.2; pasos = 3; actividad = 2;
  } else if (camina) {
    pulso = Math.round(96 + 6 * Math.sin(t / 200) + ruido * 4);
    movimiento = 0.25 + ruido * 0.1; pasos = azar(t * 3) < 0.9 ? 2 : 1; actividad = 1;
  } else {
    pulso = Math.round(66 + 6 * Math.sin(t / 1800) + ruido * 4);
    movimiento = 0.02 + Math.abs(ruido) * 0.02;
  }
  const rr = [];
  if (!actividad || azar(t * 5) < 0.5) {                                // en movimiento la señal falla a ratos
    rr.push(Math.round(60000 / pulso + 15 * Math.sin((2 * Math.PI * t) / 4) + ruido * 10));
    if (pulso >= 110) rr.push(Math.round(60000 / pulso + ruido * 8));
  }
  return { pulso, rr, movimiento, pasos, actividad, temp: 31.2 + 0.5 * Math.sin(t / 3000), estado: desvelo || recienLevantado ? 3 : quieto ? 1 : 0 };
}

function respuesta(secuencia, comando, origen, resultado, carga = new Uint8Array(0)) {
  const cuerpo = new Uint8Array(5 + carga.length);
  cuerpo.set([w.T_RESPUESTA, secuencia, comando, origen, resultado]);
  cuerpo.set(carga, 5);
  return w.armarTrama(cuerpo, false);
}

function tramaRegistro(t, f, pasos) {
  const cuerpo = new Uint8Array(112);
  const v = new DataView(cuerpo.buffer);
  cuerpo[0] = w.T_HISTORIAL; cuerpo[1] = w.DISPOSICION_SEGUNDO;
  v.setUint32(7, t, true);
  cuerpo[14] = f.pulso; cuerpo[15] = f.rr.length;
  f.rr.forEach((ms, k) => v.setUint16(16 + 2 * k, ms, true));
  v.setFloat32(33, f.movimiento, true);
  v.setUint16(49, pasos & 0xFFFF, true);
  cuerpo[55] = f.actividad;
  v.setUint16(65, Math.round(f.temp * 100), true);
  cuerpo[73] = f.estado << 4;
  return w.armarTrama(cuerpo, false);
}

function tramaMeta(clase, reloj, cuenta = 0, pagina = 0) {
  const cuerpo = new Uint8Array(21);
  const v = new DataView(cuerpo.buffer);
  cuerpo[0] = w.T_META; cuerpo[2] = clase;
  v.setUint32(3, reloj, true);
  v.setUint32(9, cuenta, true);
  v.setUint32(13, pagina, true);
  v.setUint32(17, 16, true);
  return w.armarTrama(cuerpo, false);
}

/** Un segundo de señal de movimiento (disposición 21): gravedad más un vaivén suave, inventados. */
function tramaMovimiento(t, numero, tipo = w.T_CRUDO) {
  const cuerpo = new Uint8Array(w.LARGO_MOVIMIENTO - 12);
  const v = new DataView(cuerpo.buffer);
  cuerpo[0] = tipo; cuerpo[1] = w.DISPOSICION_MOVIMIENTO; cuerpo[2] = 0x80;
  v.setUint32(11 - 8, numero, true);
  v.setUint32(15 - 8, t, true);
  v.setUint16(22 - 8, 100, true); v.setUint16(24 - 8, 100, true); cuerpo[26 - 8] = 3;
  v.setUint16(628 - 8, 100, true); v.setUint16(630 - 8, 100, true); cuerpo[632 - 8] = 5;
  for (let k = 0; k < 100; k++) {
    const fase = 2 * Math.PI * 1.2 * (numero + k / 100);
    const acel = [0.2 + 0.05 * Math.sin(fase), 0.95 + 0.04 * Math.sin(2 * fase), 0.24];
    const giro = [30 * Math.cos(fase), 4 * Math.sin(fase), 0];
    acel.forEach((g, eje) => v.setInt16(28 - 8 + 200 * eje + 2 * k, Math.round(g * 4096), true));
    giro.forEach((gs, eje) => v.setInt16(640 - 8 + 200 * eje + 2 * k, Math.round(gs * 32768 / 2000), true));
  }
  return w.armarTrama(cuerpo, false);
}

function tramaEvento(id, t, datos = []) {
  const cuerpo = new Uint8Array(12 + datos.length);
  const v = new DataView(cuerpo.buffer);
  cuerpo[0] = w.T_EVENTO;
  v.setUint16(2, id, true);
  v.setUint32(4, t, true);
  v.setUint16(10, datos.length, true);
  cuerpo.set(datos, 12);
  return w.armarTrama(cuerpo, false);
}

class Caracteristica extends EventTarget {
  constructor(alEscribir = null, leer = null) { super(); this.alEscribir = alEscribir; this.leer = leer; this.value = null; this.avisa = false; }
  async startNotifications() { this.avisa = true; return this; }
  async stopNotifications() { this.avisa = false; return this; }
  async readValue() { this.value = new DataView(this.leer().buffer); return this.value; }
  async writeValueWithResponse(datos) { await null; this.alEscribir(new Uint8Array(datos.buffer ? datos.buffer.slice(datos.byteOffset, datos.byteOffset + datos.byteLength) : datos)); }
  notificar(bytes) {
    if (!this.avisa) return;
    this.value = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.dispatchEvent(new Event('characteristicvaluechanged'));
  }
}

/**
 * Lo que una página recibiría de `navigator.bluetooth`. Opciones:
 *   dias: cuántos días de historial trae guardados la primera vez.
 *   porTramo: segundos por tramo (la pulsera real manda cerca de 60).
 *   pedazo: bytes por notificación (parte las tramas, como hace Bluetooth).
 *   recordar: guarda en este navegador hasta dónde se bajó, para no repetir al recargar.
 *   retener: acepta el pedido de historial pero no entrega nada (firmware con candado).
 *   cortarEn: se desconecta sola tras mandar ese número de tramos (para probar caídas).
 *   ahora: reloj de la simulación (segundos Unix); por defecto, el real.
 *   senal: si manda la señal de movimiento cuando se le pide (false: acepta la orden y no manda nada).
 *   ignorarParos: cuántas órdenes de apagar la señal deja pasar sin hacer caso (como un paro perdido).
 *   encendida: arranca mandando señal sin que nadie la pida (quedó encendida de antes).
 *   pideSesion: solo manda la señal si antes se le abrió una sesión de captura.
 */
export class BluetoothSimulado {
  constructor({ dias = 3, porTramo = 60, pedazo = 100, recordar = null, retener = false, cortarEn = 0, ahora = () => Math.floor(Date.now() / 1000),
    senal = true, ignorarParos = 0, encendida = false, pideSesion = false } = {}) {
    Object.assign(this, { porTramo, pedazo, recordar, retener, cortarEn, ahora, senal, ignorarParos, pideSesion });
    this.sesion = false;           // hay una sesión de captura abierta
    this.alHistorial = false;      // está guardando la señal de movimiento en su memoria
    this.grabado = [];             // tramos [desde, hasta) en que grabó la señal en su memoria
    this.paginasExtra = 0;         // páginas de memoria de más que lleva escritas por grabar la señal
    this.relojGraba = setInterval(() => { if (this.sesion || this.alHistorial) this.paginasExtra++; }, 1000);
    this.movimiento = encendida;   // está mandando la señal de movimiento
    this.registroMov = 0;
    this.ordenesDeMovimiento = []; // en el orden en que llegaron: 'abre', 'enciende', 'historial-enciende', 'para', 'apaga', 'historial-apaga'
    const guardado = recordar ? JSON.parse(localStorage.getItem(recordar) || 'null') : null;
    this.recorte = guardado ? guardado.recorte : ahora() - dias * 86400;   // primer segundo aún no entregado
    this.pasos = guardado ? guardado.pasos : 0;
    this.alarmas = new Map(guardado && guardado.alarmas ? guardado.alarmas : []);   // casilla -> segundo Unix
    this.vibraciones = [];         // pulsos de cada orden de vibrar recibida
    this.efectos = [];             // efecto (fuerza) pedido en cada orden de vibrar o de alarma
    this.porAvisar = [];           // eventos que pasaron sin conexión: van en la siguiente bajada
    this.vigia = setInterval(() => this._vigilarAlarmas(), 500);
    this.enviados = 0;
    this.confirmados = 0;
    this.repetidos = 0;
    this.espera = null;            // tramo mandado y aún sin confirmar
    this.reloj = 0;
    this.latido = 0;
    this._armarAparato();
  }

  /** Características nuevas en cada conexión, como pasa con una pulsera de verdad. */
  _armarServicios() {
    const c = {
      pulso: new Caracteristica(),
      bateria: new Caracteristica(null, () => Uint8Array.of(77)),
      comando: new Caracteristica((trama) => this._alComando(trama)),
      respuesta: new Caracteristica(), evento: new Caracteristica(), datos: new Caracteristica(),
    };
    this.c = c;
    const cadena = (s) => new Caracteristica(null, () => new TextEncoder().encode(s));
    this.servicios = {
      [w.S_PULSO]: { [w.C_PULSO]: c.pulso },
      [w.S_BATERIA]: { [w.C_BATERIA]: c.bateria },
      [w.S_FICHA]: {
        [w.C_FABRICANTE]: cadena('NOREN (simulada)'), [w.C_MODELO]: cadena('S1'),
        [w.C_FIRMWARE]: cadena('0.0.1'), [w.C_HARDWARE]: cadena('demo'),
      },
      [w.SERVICIO]: { [w.C_COMANDO]: c.comando, [w.C_RESPUESTA]: c.respuesta, [w.C_EVENTO]: c.evento, [w.C_DATOS]: c.datos },
    };
  }

  _armarAparato() {
    this._armarServicios();
    const aparato = new EventTarget();
    aparato.name = NOMBRE;
    aparato.gatt = {
      connected: false,
      connect: async () => {
        if (!aparato.gatt.connected) this._armarServicios();
        aparato.gatt.connected = true;
        clearInterval(this.latido);
        this.latido = setInterval(() => this._latir(), 1000);
        return aparato.gatt;
      },
      disconnect: () => {
        if (!aparato.gatt.connected) return;
        aparato.gatt.connected = false;
        clearInterval(this.latido); clearTimeout(this.reloj);
        this.espera = null;
        for (const x of Object.values(this.c)) x.avisa = false;
        aparato.dispatchEvent(new Event('gattserverdisconnected'));
      },
      getPrimaryService: async (nombre) => {
        const s = this.servicios[nombre];
        if (!s) throw new Error('No Services matching UUID');
        return { getCharacteristic: async (n) => { if (!s[n]) throw new Error('No Characteristics matching UUID'); return s[n]; } };
      },
    };
    this.aparato = aparato;
  }

  async requestDevice() { return this.aparato; }

  _latir() {
    if (this.movimiento && this.senal && (this.sesion || !this.pideSesion)) this._mandar(this.c.datos, tramaMovimiento(this.ahora(), this.registroMov++));
    const f = fisiologia(this.ahora());
    if (!f) return;                                                    // sin puesta no manda pulso
    const b = new Uint8Array(2 + 2 * f.rr.length);
    b[0] = 0x10; b[1] = f.pulso;
    f.rr.forEach((ms, k) => new DataView(b.buffer).setUint16(2 + 2 * k, ms, true));
    this.c.pulso.notificar(b);
  }

  _mandar(caracteristica, trama) {
    for (let i = 0; i < trama.length; i += this.pedazo) caracteristica.notificar(trama.slice(i, i + this.pedazo));
  }

  _pagina(t) { return Math.floor((t - ORIGEN) / this.porTramo) % PAGINAS; }

  _recordar() {
    if (this.recordar) localStorage.setItem(this.recordar, JSON.stringify({ recorte: this.recorte, pasos: this.pasos, alarmas: [...this.alarmas] }));
  }

  /** Abre o cierra el tramo en que la señal de movimiento se guarda en la memoria. */
  _grabar() {
    const graba = this.sesion || this.alHistorial, abierto = this.grabado.length && this.grabado[this.grabado.length - 1][1] == null;
    if (graba && !abierto) this.grabado.push([this.ahora(), null]);
    else if (!graba && abierto) this.grabado[this.grabado.length - 1][1] = this.ahora();
  }
  _grababa(t) { return this.grabado.some(([a, b]) => t >= a && (b == null || t < b)); }

  /** Manda un evento en vivo si hay conexión; si no, lo guarda para la siguiente bajada. */
  _avisar(id, t, datos = []) {
    const trama = tramaEvento(id, t, datos);
    if (this.aparato.gatt.connected && this.c.evento.avisa) this._mandar(this.c.evento, trama);
    else this.porAvisar.push(trama);
  }

  /** Como la pulsera: revisa cada medio segundo si ya toca alguna alarma, con o sin teléfono. */
  _vigilarAlarmas() {
    const ahora = this.ahora();
    for (const [casilla, unix] of this.alarmas) {
      if (unix > ahora) continue;
      this.alarmas.delete(casilla);                     // suena una vez y se borra sola
      this._recordar();
      this.vibraciones.push('alarma');
      this._avisar(w.EV_ALARMA_SONO, unix);
      this._avisar(w.EV_VIBRO, unix);
      this._avisar(w.EV_VIBRACION_TERMINO, unix + 30, [1, 0]);      // nadie la apagó: se acaba sola
    }
  }

  _alComando(trama) {
    if (trama[8] !== w.T_COMANDO) return;
    const secuencia = trama[9], comando = trama[10];
    const responder = (resultado, carga) => this._mandar(this.c.respuesta, respuesta(secuencia, comando, secuencia, resultado, carga));
    if (comando === w.SALUDO) {
      const carga = new Uint8Array(107);
      const v = new DataView(carga.buffer);
      v.setUint32(1, 770, true); v.setUint32(6, this.ahora(), true);
      carga[91] = 0; carga[92] = 0; carga[93] = 1; v.setUint32(94, 0, true);
      responder(w.EXITO, carga);
    } else if (comando === w.RANGO) {
      const carga = new Uint8Array(65);
      const v = new DataView(carga.buffer);
      v.setUint32(5, this._pagina(this.recorte), true); v.setUint32(9, (this._pagina(this.ahora()) + this.paginasExtra) % PAGINAS, true);
      v.setUint32(13, this._pagina(this.recorte), true); v.setUint32(17, 16, true); v.setUint32(21, PAGINAS, true);
      v.setUint32(41, this.recorte, true); v.setUint32(57, this.ahora(), true);
      responder(w.EXITO, carga);
    } else if (comando === w.PEDIR_HISTORIAL) {
      responder(w.EXITO);
      if (!this.retener) { this._mandar(this.c.datos, tramaMeta(w.META_INICIO, this.recorte)); this._siguienteTramo(); }
    } else if (comando === w.ABORTAR_HISTORIAL) {
      clearTimeout(this.reloj); this.espera = null;
      responder(w.EXITO);
    } else if (comando === 23) {                                       // confirmación de un tramo
      const ficha = trama.slice(12, 20);
      if (this.espera && ficha.every((x, i) => x === this.espera.ficha[i])) {
        clearTimeout(this.reloj);
        this.recorte = this.espera.hasta; this.pasos = this.espera.pasos;
        this.confirmados++;
        this.espera = null;
        this._recordar();
        this._siguienteTramo();
      }
    } else if (comando === 10) {
      responder(w.EXITO);                                              // poner la hora: se acepta y ya
    } else if (comando === w.VIBRAR) {
      // [11] revisión 1, [12..19] efectos, [20..21] vueltas por efecto, [22] repeticiones (pulsos − 1)
      if (trama[11] !== 1 || trama[22] > 7) { responder(w.FALLA, Uint8Array.of(1, 3)); return; }
      if (trama[12] < 1 || trama[12] > 127) { responder(w.FALLA, Uint8Array.of(1, 2)); return; }     // el primer efecto no puede ser una pausa
      responder(w.PENDIENTE, Uint8Array.of(1, 0));
      setTimeout(() => {
        this.vibraciones.push(trama[22] + 1);
        this.efectos.push(trama[12]);
        this._avisar(w.EV_VIBRO, this.ahora());
        responder(w.EXITO, Uint8Array.of(1, 5));
      }, 150);
    } else if (comando === w.PONER_ALARMA) {
      // [11] revisión 4, [12] casilla, [13..16] segundo Unix, [29] repeticiones, [30] duración
      const casilla = trama[12], unix = w.u32(trama, 13), duracion = trama[30];
      if (trama[11] !== 4) responder(w.FALLA, Uint8Array.of(4, 6));
      else if (casilla < 1 || casilla > w.CASILLAS_DE_ALARMA) responder(w.FALLA, Uint8Array.of(4, 11));
      else if (unix <= this.ahora()) responder(w.FALLA, Uint8Array.of(4, 10));
      else if (duracion < 30 || duracion > 120) responder(w.FALLA, Uint8Array.of(4, 4));
      else {
        this.alarmas.set(casilla, unix);
        this.efectos.push(trama[19]);                                  // con qué efecto sonará
        this._recordar();
        this._avisar(w.EV_ALARMA_GUARDADA, this.ahora(), [3, casilla, ...trama.slice(13, 17), 0, 0]);
        responder(w.EXITO, Uint8Array.of(4, 1));
      }
    } else if (comando === w.LEER_ALARMA) {
      const casilla = trama[12], carga = new Uint8Array(21);
      carga[0] = 4; carga[1] = casilla;
      new DataView(carga.buffer).setUint32(2, this.alarmas.get(casilla) || 0, true);
      if (trama[11] !== 4 || casilla < 1 || casilla > w.CASILLAS_DE_ALARMA) responder(w.FALLA, Uint8Array.of(4, 11)); else responder(w.EXITO, carga);
    } else if (comando === w.QUITAR_ALARMA) {
      if (trama[11] !== 2 || trama[12] < 1 || trama[12] > w.CASILLAS_DE_ALARMA) { responder(w.FALLA, Uint8Array.of(2)); return; }
      if (this.alarmas.delete(trama[12])) { this._recordar(); this._avisar(w.EV_ALARMA_QUITADA, this.ahora()); }
      responder(w.EXITO, Uint8Array.of(2));
    } else if (comando === w.MOVIMIENTO_EN_VIVO) {
      // [11] revisión 1, [12] 1 enciende / 0 apaga
      if (trama[11] !== 1 || trama[12] > 1) { responder(w.FALLA); return; }
      this.ordenesDeMovimiento.push(trama[12] ? 'enciende' : 'apaga');
      if (trama[12]) this.movimiento = true;
      else if (this.ignorarParos > 0) this.ignorarParos--;             // como si el paro se hubiera perdido
      else this.movimiento = false;
      responder(w.EXITO, Uint8Array.of(1));
    } else if (comando === w.EMPEZAR_CAPTURA) {
      if (trama[11] !== 1) { responder(w.FALLA); return; }
      this.ordenesDeMovimiento.push('abre');
      this.sesion = true;
      this._grabar();
      responder(w.EXITO, Uint8Array.of(1));
    } else if (comando === w.MOVIMIENTO_AL_HISTORIAL) {
      if (trama[11] !== 1 || trama[12] > 1) { responder(w.FALLA); return; }
      this.ordenesDeMovimiento.push(trama[12] ? 'historial-enciende' : 'historial-apaga');
      this.alHistorial = trama[12] === 1;
      this._grabar();
      responder(w.EXITO, Uint8Array.of(1));
    } else if (comando === w.PARAR_CAPTURA) {
      this.ordenesDeMovimiento.push('para');
      this.sesion = false;
      this._grabar();
      responder(w.EXITO, Uint8Array.of(1));
    } else responder(w.NO_SOPORTADO);
  }

  _siguienteTramo() {
    const desde = this.recorte;
    const fin = this.ahora();
    const hasta = Math.min(fin, (Math.floor((desde - ORIGEN) / this.porTramo) + 1) * this.porTramo + ORIGEN);
    if (hasta <= desde || this._pagina(desde) === this._pagina(fin)) {   // la página en curso aún no se entrega
      this._mandar(this.c.datos, tramaMeta(w.META_COMPLETO, fin));
      return;
    }
    let pasos = this.pasos, cuenta = 0;
    for (const trama of this.porAvisar.splice(0)) this._mandar(this.c.datos, trama);      // lo que pasó sin conexión
    for (let t = desde; t < hasta; t++) {
      const f = fisiologia(t);
      if (!f) { pasos = 0; continue; }                                 // al volver a ponérsela, el contador arranca de cero
      pasos += f.pasos;
      this._mandar(this.c.datos, tramaRegistro(t, f, pasos));
      if (this._grababa(t)) this._mandar(this.c.datos, tramaMovimiento(t, t, w.T_HISTORIAL));      // la señal guardada sale con el historial
      cuenta++;
    }
    const fin_ = tramaMeta(w.META_FIN, hasta, cuenta, this._pagina(hasta));
    this.espera = { ficha: w.fichaDeFin(fin_), hasta, pasos, trama: fin_ };
    this._mandar(this.c.datos, fin_);
    this.enviados++;
    if (this.cortarEn && this.enviados === this.cortarEn) { setTimeout(() => this.aparato.gatt.disconnect(), 0); return; }
    // Como la pulsera real: si no le confirman, repite el fin de tramo a los dos segundos.
    this.reloj = setTimeout(() => { if (this.espera) { this.repetidos++; this._mandar(this.c.datos, this.espera.trama); } }, 2000);
  }
}
