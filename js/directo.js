// Fuente de datos «directo»: esta misma app habla con la pulsera por Bluetooth (Web
// Bluetooth) y guarda todo en el aparato. No hace falta la computadora.
//
// Ofrece los mismos métodos y eventos que la fuente «puente» (puente.js), para que la app
// no tenga que saber de dónde vienen los datos.
//
// Dónde funciona: Chrome y Edge (Android, Windows, Mac) y, en iPhone, la app Bluefy.
// Safari no tiene Web Bluetooth.

import * as w from './whoop5.js?v=20261228-1706';
import { abrirAlmacen } from './almacen.js?v=20261228-1706';
import { Historial, recuperar } from './historial.js?v=20261228-1706';
import { resumirMovimiento } from './movimiento.js?v=20261228-1706';

const ENTRE_BAJADAS = 10 * 60e3;          // con la app abierta, cada cuánto se revisa el historial
const ENTRE_VOLCADOS = 30e3;              // cada cuánto se guarda lo captado en vivo
const REINTENTOS = [2e3, 5e3, 10e3, 20e3, 30e3];
const ENTRENAMIENTO_OLVIDADO = 6 * 3600e3;   // un entrenamiento abierto más de esto se termina solo al conectar

const texto = (vista) => new TextDecoder().decode(vista).replace(/\0+$/, '').trim();

/** Los RR del perfil estándar vienen en 1/1024 s; la WHOOP los manda en milisegundos. */
const unidadRR = (nombre) => (/WHOOP/i.test(nombre || '') ? 1000 : 1024);

/** Lectura de la característica estándar de pulso (0x2A37). */
export function interpretarPulso(vista, ts, rrPorSegundo = 1024) {
  const banderas = vista.getUint8(0);
  let p = 1, bpm;
  if (banderas & 1) { bpm = vista.getUint16(p, true); p += 2; } else { bpm = vista.getUint8(p); p += 1; }
  if (banderas & 8) p += 2;                                   // energía gastada: no se usa
  const rr = [];
  if (banderas & 16) for (; p + 1 < vista.byteLength; p += 2) rr.push(Math.round(vista.getUint16(p, true) * 1000 / rrPorSegundo));
  const contacto = banderas & 4 ? Boolean(banderas & 2) : null;
  return { ts, bpm, rr, contacto };
}

export class Directo extends EventTarget {
  /**
   * `bluetooth`: por defecto el del navegador; las pruebas pasan una pulsera simulada.
   * `confirmar(nombre)`: pregunta a la persona si esa es su pulsera (la primera vez).
   */
  static async crear({ bluetooth = globalThis.navigator?.bluetooth, base = 'noren', confirmar = async () => true, tiempos = {}, soloMirar = false } = {}) {
    const d = new Directo();
    d.modo = 'directo';
    d.bluetooth = bluetooth || null;
    d.confirmar = confirmar;
    d.tiempos = tiempos;
    d.soloMirar = soloMirar;
    d.almacen = await abrirAlmacen(base);
    d.recuperados = await recuperar(d.almacen).catch(() => 0);
    d.ent = (await d.almacen.leer('entrenamiento')) || { activo: false, inicio: null, fin: null, arranque: null, paro: null };
    d.almacen.podarCrudo().catch(() => {});
    const elegido = await d.almacen.leer('dispositivo');
    d.e = {
      fase: !d.bluetooth ? 'sin-bluetooth' : elegido ? 'desconectado' : 'sin-elegir',
      elegido, dispositivo: null, fabricante: null, modelo: null, firmware: null, hardware: null,
      bateria: null, conectado_desde: null, ultima: null, detalle: null,
      historial: (await d.almacen.leer('historial')) || { fase: 'sin-probar' },
    };
    if (d.e.historial.fase === 'bajando') d.e.historial.fase = 'incompleto';
    return d;
  }

  constructor() {
    super();
    this.dispositivo = null;        // el aparato Bluetooth elegido, mientras la página siga abierta
    this.historial = null;
    this.pendientes = [];           // lecturas en vivo aún sin guardar
    this.reloj = 0;
    this.relojVolcado = 0;
    this.intento = 0;
    this.querido = false;           // la persona pidió estar conectada
    this.pedirBajada = null;        // despierta a la vuelta de bajadas
    this.cerrojo = null;            // mantiene la pantalla encendida mientras baja
    this.ent = { activo: false, inicio: null, fin: null, arranque: null, paro: null };      // entrenamiento en curso o el último
    this.pausaBajada = false;       // una orden urgente (iniciar o terminar entrenamiento) pide el canal
  }

  // ───────────────────── lo mismo que ofrece el puente ─────────────────────

  async estado() { return { ahora: Date.now(), estado: this.e, totales: await this.almacen.totales() }; }
  async recientes(segundos) { await this._volcar(); return this.almacen.recientes(Date.now() - segundos * 1000, Date.now() + 1000); }
  pulso(desde, hasta, pasoSeg) { return this.almacen.pulso(desde, hasta, pasoSeg); }
  rr(desde, hasta) { return this.almacen.rr(desde, hasta); }
  minutos(desde, hasta) { return this.almacen.minutos(desde, hasta); }
  hrv5(desde, hasta) { return this.almacen.hrv5(desde, hasta); }
  csv(tipo, desde, hasta) { return this.almacen.csv(tipo, desde, hasta); }
  escuchar() { queueMicrotask(() => this._emitir('enlace', { abierto: true })); }
  detener() {}

  _emitir(tipo, detalle = {}) { this.dispatchEvent(new CustomEvent(tipo, { detail: { tipo, ...detalle } })); }

  _cambiar(cambios) {
    Object.assign(this.e, cambios);
    this._emitir('estado', { estado: this.e, ahora: Date.now() });
  }

  _historial(h) {
    this.e.historial = h;
    if (h.fase !== 'bajando') this.almacen.poner('historial', h).catch(() => {});
    this._emitir('estado', { estado: this.e, ahora: Date.now() });
  }

  // ─────────────────────────────── conectar ───────────────────────────────

  /**
   * Abre la conexión. La primera vez (o tras recargar la página) el navegador muestra su
   * lista de aparatos, y eso solo puede pasar como respuesta a un toque de la persona.
   */
  async conectar() {
    if (!this.bluetooth) throw new Error('Este navegador no tiene Bluetooth.');
    this.querido = true;
    clearTimeout(this.reloj);
    if (!this.dispositivo) {
      const elegido = this.e.elegido;
      const dispositivo = await this.bluetooth.requestDevice({
        // Con pulsera ya elegida solo se ofrece esa: así no aparece la de otra persona.
        filters: elegido ? [{ name: elegido }] : [{ namePrefix: 'WHOOP' }, { services: [w.S_PULSO] }],
        optionalServices: [w.S_PULSO, w.S_BATERIA, w.S_FICHA, w.SERVICIO],
      });
      const nombre = dispositivo.name || 'Sin nombre';
      if (!elegido) {
        if (!(await this.confirmar(nombre))) { this.querido = false; return false; }
        await this.almacen.poner('dispositivo', nombre);
        this.e.elegido = nombre;
      }
      this.dispositivo = dispositivo;
      dispositivo.addEventListener('gattserverdisconnected', () => this._alCaer());
    }
    this.intento = 0;
    await this._abrir();
    return true;
  }

  async _abrir() {
    const dispositivo = this.dispositivo;
    this._cambiar({ fase: 'conectando', detalle: null, dispositivo: dispositivo.name });
    try {
      const servidor = await dispositivo.gatt.connect();
      const unidad = unidadRR(dispositivo.name);

      const pulso = await (await servidor.getPrimaryService(w.S_PULSO)).getCharacteristic(w.C_PULSO);
      pulso.addEventListener('characteristicvaluechanged', (e) => this._alPulso(e.target.value, unidad));
      await pulso.startNotifications();

      await this._leerFicha(servidor);
      this.intento = 0;
      this._cambiar({ fase: 'conectado', conectado_desde: Date.now() });
      clearInterval(this.relojVolcado);
      this.relojVolcado = setInterval(() => this._volcar(), ENTRE_VOLCADOS);
      navigator.storage?.persist?.().catch(() => {});      // pedir que el navegador no borre lo guardado
      this._vueltaDeHistorial(servidor);                   // sigue por su cuenta mientras dure la conexión
    } catch (e) {
      this._cambiar({ fase: 'error', detalle: mensaje(e) });
      this._reintentar();
      throw e;
    }
  }

  /** Batería, fabricante, modelo y versiones. Todo opcional: si algo falta, se sigue. */
  async _leerFicha(servidor) {
    try {
      const c = await (await servidor.getPrimaryService(w.S_BATERIA)).getCharacteristic(w.C_BATERIA);
      const alLlegar = (vista) => { this.e.bateria = vista.getUint8(0); this._emitir('bateria', { ts: Date.now(), pct: this.e.bateria }); };
      c.addEventListener('characteristicvaluechanged', (e) => alLlegar(e.target.value));
      alLlegar(await c.readValue());
      await c.startNotifications().catch(() => {});
    } catch { /* sin servicio de batería */ }
    try {
      const info = await servidor.getPrimaryService(w.S_FICHA);
      const leer = async (nombre) => { try { return texto(await (await info.getCharacteristic(nombre)).readValue()); } catch { return null; } };
      this.e.fabricante = await leer(w.C_FABRICANTE);
      this.e.modelo = await leer(w.C_MODELO);
      this.e.firmware = await leer(w.C_FIRMWARE);
      this.e.hardware = await leer(w.C_HARDWARE);
    } catch { /* sin ficha del aparato */ }
  }

  _alPulso(vista, unidad) {
    let lectura;
    try { lectura = interpretarPulso(vista, Date.now(), unidad); } catch { return; }
    this.pendientes.push(lectura);
    this.e.ultima = lectura;
    this._emitir('pulso', lectura);
  }

  async _volcar() {
    if (!this.pendientes.length) return;
    const lote = this.pendientes;
    this.pendientes = [];
    try { await this.almacen.guardarVivo(lote.filter((l) => l.bpm > 0)); }
    catch { this.pendientes = lote.concat(this.pendientes); }
  }

  // ─────────────────────────────── historial ──────────────────────────────

  async _vueltaDeHistorial(servidor) {
    const dispositivo = this.dispositivo;
    let historial;
    try {
      historial = new Historial({
        servicio: await servidor.getPrimaryService(w.SERVICIO),
        almacen: this.almacen,
        avisar: (h) => this._historial(h),
        debeParar: () => !this.querido || !dispositivo.gatt.connected || this.pausaBajada,
        tiempos: this.tiempos,
        soloMirar: this.soloMirar,
        alEvento: (ev, enVivo) => this._alEvento(ev, enVivo),
        alCrudoSuelto: (paro) => this._emitir('movimiento', { suelta: true, paro, ts: Date.now() }),
      });
      this.historial = historial;
      const saludo = await historial.preparar();
      if (!this.e.firmware) this.e.firmware = saludo.firmware;
      historial.entrenando = Boolean(this.ent.activo);      // si hay entrenamiento en curso, la señal en vivo es esperada
    } catch (e) {
      if (!dispositivo.gatt.connected) return;
      const m = mensaje(e);
      const sinEmparejar = /auth|encrypt|pair|secur|permit|insufficient|not supported|no services/i.test(m);
      this._historial(sinEmparejar
        ? { fase: 'sin-emparejar', detalle: 'La pulsera no dio acceso a su historial. Hay que emparejarla con este aparato.' }
        : { fase: 'error', detalle: m });
      return;
    }

    while (this.historial === historial && dispositivo.gatt.connected && this.querido) {
      // Durante un entrenamiento no se baja historial: el canal queda libre para «Terminar» y
      // todo lo grabado se baja de una vez al final. Tampoco mientras una orden urgente lo pide.
      if (this.ent.activo && !this.pausaBajada && Date.now() - this.ent.inicio > ENTRENAMIENTO_OLVIDADO) {
        // Quedó abierto de hace muchas horas: se termina solo, para que la pulsera deje de grabar de más.
        try { await this.terminarEntrenamiento(); } catch { await new Promise((ok) => setTimeout(ok, 5000)); }
        continue;
      }
      if (this.ent.activo || this.pausaBajada) {
        await new Promise((ok) => { const reloj = setTimeout(ok, 2000); this.pedirBajada = () => { clearTimeout(reloj); ok(); }; });
        this.pedirBajada = null;
        continue;
      }
      this._historial({ ...this.e.historial, fase: 'bajando', registros: 0, avance: null });
      await this._pantallaEncendida(true);
      let resultado;
      try { resultado = await historial.bajar(); }
      catch (e) { resultado = { fase: 'error', registros: 0, revisado: Date.now(), detalle: mensaje(e) }; }
      await this._pantallaEncendida(false);
      if (this.historial !== historial) return;
      this._historial(resultado);
      if (this.soloMirar) return;                          // la prueba se hace una sola vez
      const espera = { 'al-dia': ENTRE_BAJADAS, retenido: 3600e3 }[resultado.fase] ?? 60e3;
      await new Promise((ok) => { const reloj = setTimeout(ok, espera); this.pedirBajada = () => { clearTimeout(reloj); ok(); }; });
      this.pedirBajada = null;
    }
  }

  /** Revisa ya si hay historial nuevo, sin esperar a la siguiente vuelta. */
  bajarAhora() { if (this.pedirBajada) this.pedirBajada(); }

  // ─────────────────────────── vibración y alarma ──────────────────────────
  // Son las únicas órdenes que cambian algo en la pulsera. Todas devuelven {ok, texto} con
  // lo que contestó; nada se da por hecho si la pulsera no lo confirma.

  /** Avisos de la pulsera sobre alarmas y vibración, en vivo o al bajar el historial. */
  _alEvento(ev, enVivo) {
    if (![w.EV_ALARMA_GUARDADA, w.EV_ALARMA_SONO, w.EV_ALARMA_QUITADA, w.EV_VIBRO, w.EV_VIBRACION_TERMINO].includes(ev.id)) return;
    this._emitir('aviso', { id: ev.id, ts: ev.reloj * 1000, enVivo, causa: ev.id === w.EV_VIBRACION_TERMINO && ev.datos.length > 1 ? ev.datos[1] : null });
  }

  async _orden(numero, armar, hecho, espera = 12e3) {
    const historial = this.historial;
    if (!historial || !this.dispositivo || !this.dispositivo.gatt.connected) throw new Error('Conecta la pulsera primero.');
    const r = await historial.ordenar(numero, armar, espera);
    const estado = r.cuerpo.length > 1 ? r.cuerpo[1] : null;
    const motivo = estado != null && w.ESTADOS_DE_ORDEN[estado] ? ` (${w.ESTADOS_DE_ORDEN[estado]})` : estado != null ? ` (código ${estado})` : '';
    if (r.resultado === w.EXITO) return { ok: true, texto: hecho, estado, cuerpo: r.cuerpo };
    if (r.resultado === w.PENDIENTE) return { ok: true, texto: `${hecho} La pulsera la dejó en curso y no mandó la confirmación final.`, estado, cuerpo: r.cuerpo };
    if (r.resultado === w.NO_SOPORTADO) return { ok: false, texto: 'La pulsera dice que no admite esta orden.', estado, cuerpo: r.cuerpo };
    if (r.resultado === w.FALLA) return { ok: false, texto: `La pulsera rechazó la orden${motivo}.`, estado, cuerpo: r.cuerpo };
    return { ok: false, texto: 'La pulsera no contestó a la orden.', estado: null, cuerpo: r.cuerpo };
  }

  /** Vibra ahora (1 a 8 pulsos) con esa fuerza (100, 80, 60, 40 o 20). */
  vibrar(pulsos = 1, intensidad = 100) {
    return this._orden(w.VIBRAR, (s) => w.vibrar(s, pulsos, intensidad), 'La pulsera aceptó la orden de vibrar.', 15e3);
  }

  /** Guarda una alarma en la casilla (1 a 6) para el instante `unix` (segundos). Suena una vez, con esa fuerza. */
  ponerAlarma(casilla, unix, intensidad = 100) {
    return this._orden(w.PONER_ALARMA, (s) => w.ponerAlarma(s, casilla, unix, 30, intensidad), 'La pulsera guardó la alarma.');
  }

  /** Borra la alarma de una casilla. */
  quitarAlarma(casilla) {
    return this._orden(w.QUITAR_ALARMA, (s) => w.quitarAlarma(s, casilla), 'La pulsera borró la alarma.');
  }

  /** Lo que la pulsera dice tener en una casilla: {ok, unix} (unix null = vacía). */
  async leerAlarma(casilla) {
    const r = await this._orden(w.LEER_ALARMA, (s) => w.leerAlarma(s, casilla), 'La pulsera contestó.');
    const unix = r.ok && r.cuerpo.length >= 6 ? w.u32(r.cuerpo, 2) : null;
    return { ...r, unix: unix || null };
  }

  // ─────────────────────────── entrenamiento (en pruebas) ──────────────────────────
  // «Iniciar» le pide a la pulsera que guarde la señal completa de movimiento en su memoria
  // mientras dure el entrenamiento; «Terminar» la manda a parar, lo comprueba y baja el historial.
  // Lo que se pidió y lo que contestó queda anotado: nada se da por hecho.

  /** Toma el canal de órdenes aunque haya una bajada en curso (la bajada sigue después). */
  async _conCanal(accion) {
    const historial = this.historial;
    if (!historial || !this.dispositivo || !this.dispositivo.gatt.connected) throw new Error('Conecta la pulsera primero.');
    this.pausaBajada = true;
    try {
      for (let k = 0; k < 90 && historial.enUso && this.historial === historial; k++) await new Promise((ok) => setTimeout(ok, 500));
      if (this.historial !== historial) throw new Error('Se perdió la conexión con la pulsera.');
      await this._pantallaEncendida(true);
      return await accion(historial);
    } finally {
      this.pausaBajada = false;
      await this._pantallaEncendida(false);
    }
  }

  async _guardarEntrenamiento(ent) {
    this.ent = ent;
    await this.almacen.poner('entrenamiento', ent).catch(() => {});
    this._emitir('entrenamiento', { entrenamiento: ent });
    return ent;
  }

  /** Empieza un entrenamiento. Devuelve su estado: {activo, inicio, arranque: lo que contestó la pulsera}. */
  async iniciarEntrenamiento(avisar = () => {}) {
    if (this.ent.activo) throw new Error('Ya hay un entrenamiento en curso.');
    const arranque = await this._conCanal((h) => h.iniciarEntrenamiento({ avisar }));
    return this._guardarEntrenamiento({ activo: true, inicio: Date.now(), fin: null, arranque, paro: null });
  }

  /** Termina el entrenamiento: manda parar, lo comprueba y pide el historial (ahí viene lo grabado). */
  async terminarEntrenamiento(avisar = () => {}) {
    const paro = await this._conCanal((h) => h.terminarEntrenamiento({ avisar }));
    const ent = await this._guardarEntrenamiento({ ...this.ent, activo: false, fin: Date.now(), paro });
    const lista = (await this.almacen.leer('entrenamientos', [])).concat([{ inicio: ent.inicio, fin: ent.fin, graba: Boolean(ent.arranque && ent.arranque.graba), paro: paro.confirmado }]).slice(-50);
    await this.almacen.poner('entrenamientos', lista).catch(() => {});
    this.bajarAhora();
    return ent;
  }

  /** Manda parar otra vez (por si un paro quedó sin confirmar) y anota el resultado. */
  async repetirParo() {
    const paro = await this._conCanal((h) => h.pararMovimiento());
    if (!this.ent.activo && this.ent.fin) await this._guardarEntrenamiento({ ...this.ent, paro: { ...this.ent.paro, ...paro } });
    return paro;
  }

  // ─────────────────── señal completa de movimiento (en pruebas) ───────────────────
  // La pulsera manda, mientras se le pide, 100 muestras por segundo del acelerómetro y del
  // giroscopio. Se guarda tal cual junto al resto del crudo (y de ahí se copia a la nube).

  /**
   * Captura `segundos` de señal y la manda a parar. Devuelve {respuesta, resumen, paro,
   * guardado, cortada, error, cuando}; `avisar` recibe el avance. Nada se da por hecho:
   * `paro.confirmado` solo es true si la señal dejó de llegar. `conSesion` abre antes una
   * sesión de captura: es el segundo intento, para cuando el envío solo no dio señal.
   */
  async capturarMovimiento(segundos = 15, avisar = () => {}, conSesion = false) {
    const historial = this.historial;
    if (!historial || !this.dispositivo || !this.dispositivo.gatt.connected) throw new Error('Conecta la pulsera primero.');
    await this._pantallaEncendida(true);
    let informe;
    try { informe = await historial.capturarMovimiento({ segundos, avisar, conSesion }); } finally { await this._pantallaEncendida(false); }
    const resultado = { respuesta: informe.respuesta, sesion: informe.sesion, conSesion, resumen: resumirMovimiento(informe.tramas), paro: informe.paro,
      guardado: informe.guardado, cortada: informe.cortada, error: informe.error, cuando: Date.now() };
    await this.almacen.poner('movimiento', resultado).catch(() => {});
    return resultado;
  }

  /** Manda parar otra vez y comprueba que la señal deje de llegar. Devuelve el paro. */
  async pararMovimiento() {
    const historial = this.historial;
    if (!historial || !this.dispositivo || !this.dispositivo.gatt.connected) throw new Error('Conecta la pulsera primero.');
    return historial.pararMovimiento();
  }

  async _pantallaEncendida(si) {
    try {
      this.bluetooth.setScreenDimEnabled?.(!si);                 // así se pide en Bluefy
      if (si && !this.cerrojo && navigator.wakeLock) this.cerrojo = await navigator.wakeLock.request('screen');
      if (!si && this.cerrojo) { await this.cerrojo.release(); this.cerrojo = null; }
    } catch { this.cerrojo = null; }
  }

  // ───────────────────────────── caídas y cierre ───────────────────────────

  _alCaer() {
    clearInterval(this.relojVolcado);
    this._volcar();
    if (this.historial) { this.historial.cortar(); this.historial = null; }
    if (this.pedirBajada) this.pedirBajada();
    if (this.e.historial.fase === 'bajando') this.e.historial = { ...this.e.historial, fase: 'incompleto' };
    if (!this.querido) { this._cambiar({ fase: this.e.elegido ? 'desconectado' : 'sin-elegir', conectado_desde: null }); return; }
    this._cambiar({ fase: 'buscando', conectado_desde: null, detalle: 'Se perdió la conexión; reintentando.' });
    this._reintentar();
  }

  _reintentar() {
    if (!this.querido || !this.dispositivo) return;
    clearTimeout(this.reloj);
    if (this.intento >= REINTENTOS.length + 6) {      // tras varios minutos, que la persona decida
      this.querido = false;
      this._cambiar({ fase: 'desconectado', detalle: 'No encontré la pulsera. Acércala y toca Conectar.' });
      return;
    }
    const espera = REINTENTOS[Math.min(this.intento, REINTENTOS.length - 1)];
    this.intento++;
    this.reloj = setTimeout(() => { if (this.querido && !this.dispositivo.gatt.connected) this._abrir().catch(() => {}); }, espera);
  }

  async desconectar() {
    this.querido = false;
    clearTimeout(this.reloj);
    if (this.dispositivo && this.dispositivo.gatt.connected) this.dispositivo.gatt.disconnect();
    else this._cambiar({ fase: this.e.elegido ? 'desconectado' : 'sin-elegir', conectado_desde: null });
    await this._volcar();
  }

  /** Deja de leer esta pulsera. Lo ya guardado se conserva. */
  async olvidar() {
    await this.desconectar();
    this.dispositivo = null;
    await this.almacen.poner('dispositivo', null);
    this._cambiar({ fase: 'sin-elegir', elegido: null, dispositivo: null, fabricante: null, modelo: null, firmware: null,
      hardware: null, bateria: null, ultima: null, detalle: null });
  }
}

function mensaje(e) {
  return e && e.message ? e.message : String(e);
}
