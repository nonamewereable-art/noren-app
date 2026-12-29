// Descarga del historial que una WHOOP 5.0 guarda por su cuenta (un registro por segundo),
// directo desde el navegador. Es el mismo procedimiento que software/puente-ble/puente/historial.py.
//
// Cómo baja:
//   1. saludo y rango de datos;
//   2. pedir historial;
//   3. la pulsera manda un tramo (registros, eventos, consola) y un «fin de tramo» con una ficha;
//   4. el tramo se guarda tal cual en este aparato y SOLO ENTONCES se devuelve la ficha:
//      con eso la pulsera suelta ese tramo y manda el siguiente;
//   5. termina con «completo», al desconectarse o tras un silencio largo.
//
// Si la pulsera acepta el pedido pero no manda nada habiendo datos pendientes, el historial
// está retenido (pasa en firmware reciente sin membresía); entonces solo queda el pulso en vivo.

import * as w from './whoop5.js?v=20261228-1706';

const ESPERA_PRIMER_DATO = 25e3;     // sin que llegue nada tras pedir: retenido
const ESPERA_SILENCIO = 30e3;        // silencio a media descarga: se corta y se sigue luego
const DESFASE_RELOJ_MAXIMO = 60;     // s; más que esto y se pone la hora de la pulsera
const RELOJ_MINIMO = 1_577_836_800;  // 2020-01-01: antes de esto el reloj de la pulsera no es válido
const TRAMOS_POR_TANDA = 30;         // cada cuántos tramos se pasan a los bloques por hora
const ENTRE_AVISOS = 700;            // ms entre avisos de avance
// Señal completa de movimiento (en pruebas)
const CAPTURA_PRIMERA = 6e3;         // si en este tiempo no llega señal, no hay nada que esperar
const CAPTURA_GRACIA = 2e3;          // tras mandar parar: lo que ya venía en camino
const CAPTURA_SILENCIO = 10e3;       // tanto tiempo sin señal para dar el paro por confirmado
const INTENTOS_DE_PARO = 3;
const PAROS_SOLOS_MAXIMOS = 3;       // por conexión: veces que la app apaga sola una señal que nadie pidió
const RITMO_GRABANDO = 0.2;          // páginas de memoria por segundo: lo normal es 0.07; grabando la señal, de 0.3 a 1
const TANDA_EN_VIVO = 30;            // en un entrenamiento, cada cuántas tramas en vivo se guardan

const pausa = (ms) => new Promise((ok) => setTimeout(ok, ms));

/** Varias tramas en un solo bloque de bytes, una tras otra. */
function juntar(tramas) {
  const bytes = new Uint8Array(tramas.reduce((n, t) => n + t.length, 0));
  tramas.reduce((p, t) => { bytes.set(t, p); return p + t.length; }, 0);
  return bytes;
}

/** Fila de espera: quien toma aguarda hasta que llegue algo o se acabe el tiempo (null). */
class Cola {
  constructor() { this.cosas = []; this.aguarda = null; }
  poner(x) {
    if (this.aguarda) { const dar = this.aguarda; this.aguarda = null; dar(x); } else this.cosas.push(x);
  }
  tomar(ms) {
    if (this.cosas.length) return Promise.resolve(this.cosas.shift());
    return new Promise((ok) => {
      const reloj = setTimeout(() => { this.aguarda = null; ok(null); }, ms);
      this.aguarda = (x) => { clearTimeout(reloj); ok(x); };
    });
  }
  vaciar() { this.cosas.length = 0; }
}

const iguales = (a, b) => Boolean(a && b) && a.length === b.length && a.every((v, i) => v === b[i]);

/** Saca registros y eventos válidos de una lista de tramas. */
export function decodificar(tramas, ahoraS = Date.now() / 1000) {
  const tope = ahoraS + 86_400;
  const registros = [], eventos = [];
  for (const t of tramas) {
    if (w.esRegistroSegundo(t)) {
      const r = w.leerRegistro(t);
      if (r.reloj > RELOJ_MINIMO && r.reloj < tope) registros.push(r);
    } else if (t[8] === w.T_EVENTO) {
      const e = w.leerEvento(t);
      if (e.reloj > RELOJ_MINIMO && e.reloj < tope) eventos.push(e);
    }
  }
  return { registros, eventos };
}

/** Rehace lo que quedó a medias si la app se cerró en plena bajada. Devuelve cuántos registros recuperó. */
export async function recuperar(almacen) {
  const filas = await almacen.crudoPendiente();
  if (!filas.length) return 0;
  const tramas = [];
  for (const f of filas) tramas.push(...new w.Ensamblador().recibir(new Uint8Array(f.bytes)));
  const { registros, eventos } = decodificar(tramas);
  await almacen.integrar(registros, eventos, filas.map((f) => f.n));
  return registros.length;
}

export class Historial {
  /**
   * `servicio`: el servicio propio de la pulsera, ya obtenido de una conexión abierta.
   * `avisar(estado)`: se llama con el avance. `debeParar()`: true para cortar la bajada.
   */
  constructor({ servicio, almacen, avisar, debeParar, tiempos = {}, soloMirar = false, alEvento = null, alCrudoSuelto = null }) {
    this.servicio = servicio;
    this.almacen = almacen;
    this.avisar = avisar;
    this.debeParar = debeParar;
    this.alEvento = alEvento;        // (evento, enVivo): avisos de la pulsera, en vivo o dentro del historial
    this.enUso = false;              // una bajada o una orden en curso: comparten el canal de respuestas
    this.soloMirar = soloMirar;      // prueba: recibe el primer tramo y NO lo confirma (la pulsera lo conserva)
    this.esperaPrimerDato = tiempos.primerDato ?? ESPERA_PRIMER_DATO;
    this.esperaSilencio = tiempos.silencio ?? ESPERA_SILENCIO;
    this.secuencia = 0;
    this.respuestas = new Cola();
    this.datos = new Cola();
    this.canales = [];
    this.cortado = false;
    // señal completa de movimiento
    this.alCrudoSuelto = alCrudoSuelto;   // (paro): la app apagó sola una señal que nadie pidió
    this.t = { primera: tiempos.capturaPrimera ?? CAPTURA_PRIMERA, gracia: tiempos.capturaGracia ?? CAPTURA_GRACIA, silencio: tiempos.capturaSilencio ?? CAPTURA_SILENCIO };
    this.captura = null;             // {tramas}: mientras se captura o se comprueba un paro
    this.parando = false;
    this.sueltas = 0;                // tramas de señal que llegaron sin pedirlas
    this.parosSolos = 0;
    this.entrenando = false;         // entrenamiento en curso: la señal en vivo es esperada y se guarda
    this.vivo = [];                  // tramas en vivo del entrenamiento, aún sin guardar
    this.vivas = 0;
    this.volcando = false;
  }

  // ─────────────────────────────── canal ───────────────────────────────

  _siguiente() { this.secuencia = (this.secuencia % 255) + 1; return this.secuencia; }

  async _escribir(trama) {
    if (this.comando.writeValueWithResponse) await this.comando.writeValueWithResponse(trama);
    else await this.comando.writeValue(trama);
  }

  async _pedir(numero, argumentos = [0], espera = 10e3) {
    const secuencia = this._siguiente();
    await this._escribir(w.armar(secuencia, numero, argumentos));
    const fin = performance.now() + espera;
    for (;;) {
      const resto = fin - performance.now();
      if (resto <= 0 || this.cortado) return null;
      const r = await this.respuestas.tomar(resto);
      if (!r) return null;
      if (r.comando === numero && r.origen === secuencia && r.resultado !== w.PENDIENTE) return r;
    }
  }

  /**
   * Manda una orden que cambia algo en la pulsera (vibrar, alarma) y espera su respuesta.
   * `armar(secuencia)` devuelve la trama, hecha con una de las funciones de whoop5.js.
   * Devuelve {resultado, cuerpo, pendiente}; `resultado` es null si la pulsera no contestó.
   * No se mezcla con una bajada: las dos usan el mismo canal de respuestas.
   */
  async ordenar(numero, armar, espera = 12e3) {
    if (this.enUso) throw new Error('La pulsera está ocupada bajando su historial. Espera a que termine y vuelve a intentar.');
    if (this.cortado || !this.comando) throw new Error('La pulsera no está conectada.');
    this.enUso = true;
    try { return await this._ordenar(numero, armar, espera); } finally { this.enUso = false; }
  }

  /** Lo mismo que `ordenar`, sin tomar el canal: para quien ya lo tiene tomado. */
  async _ordenar(numero, armar, espera = 12e3) {
    this.respuestas.vaciar();
    const secuencia = this._siguiente();
    await this._escribir(armar(secuencia));
    const fin = performance.now() + espera;
    let pendiente = false;
    for (;;) {
      const resto = fin - performance.now();
      const r = resto > 0 && !this.cortado ? await this.respuestas.tomar(resto) : null;
      if (!r) return { resultado: pendiente ? w.PENDIENTE : null, cuerpo: new Uint8Array(0), pendiente };
      if (r.comando !== numero || r.origen !== secuencia) continue;
      if (r.resultado === w.PENDIENTE) { pendiente = true; continue; }      // «en curso»: falta la respuesta final
      return { resultado: r.resultado, cuerpo: r.cuerpo, pendiente };
    }
  }

  // ─────────────── señal completa de movimiento (en pruebas) ───────────────
  // La pulsera manda una trama por segundo con 100 muestras de cada eje del acelerómetro y
  // del giroscopio. Lo delicado es el paro: si se pierde, la pulsera sigue mandando (y gastando
  // batería y memoria). Por eso el paro se manda siempre, se comprueba y se repite si hace falta.

  _alCrudo(trama) {
    if (this.captura) { this.captura.tramas.push(trama); return; }
    if (this.entrenando) {             // lo que llega en vivo durante un entrenamiento se guarda por tandas
      this.vivo.push(trama);
      this.vivas++;
      if (this.vivo.length >= TANDA_EN_VIVO) this._volcarVivo();
      return;
    }
    // Señal que nadie pidió: quedó encendida de una vez anterior. La app la apaga sola.
    this.sueltas++;
    if (!this.parando && this.parosSolos < PAROS_SOLOS_MAXIMOS) this._pararSolo();
  }

  async _volcarVivo() {
    if (this.volcando || !this.vivo.length) return;
    this.volcando = true;
    const lote = this.vivo.splice(0);
    try { await this._guardarCaptura(lote); } catch { this.vivo.unshift(...lote); } finally { this.volcando = false; }
  }

  /** Páginas de memoria que la pulsera escribió entre dos lecturas del rango de datos. */
  _paginasEntre(a, b) {
    const total = b.paginasTotales || 1;
    return (((b.paginaEscritura - a.paginaEscritura) % total) + total) % total;
  }

  /**
   * Cierra la captura (82), apaga el envío en vivo (106) y el guardado al historial (105), y
   * comprueba que la señal deje de llegar y que la memoria vuelva a llenarse al ritmo normal.
   * Si algo sigue, repite. Las tres órdenes son inofensivas aunque no hubiera nada encendido.
   */
  async _pararMovimiento() {
    const paro = { confirmado: false, intentos: 0, respuestas: [], despues: 0, ritmo: null };
    const c = this.captura;
    for (let intento = 1; intento <= INTENTOS_DE_PARO && !this.cortado; intento++) {
      paro.intentos = intento;
      const a = await this._ordenar(w.PARAR_CAPTURA, (s) => w.pararCaptura(s), 5e3);
      await pausa(300);                                    // nunca dos órdenes pegadas
      const b = await this._ordenar(w.MOVIMIENTO_EN_VIVO, (s) => w.movimientoEnVivo(s, false), 5e3);
      await pausa(300);
      const d = await this._ordenar(w.MOVIMIENTO_AL_HISTORIAL, (s) => w.movimientoAlHistorial(s, false), 5e3);
      paro.respuestas.push([a.resultado, b.resultado, d.resultado]);
      await pausa(this.t.gracia);
      const p0 = await this._rango(), t0 = performance.now();
      const antes = c.tramas.length;
      await pausa(this.t.silencio);
      const llegaron = c.tramas.length - antes;
      const p1 = await this._rango();
      paro.ritmo = p0 && p1 ? this._paginasEntre(p0, p1) / ((performance.now() - t0) / 1000) : null;
      paro.despues += llegaron;
      if (!llegaron && !(paro.ritmo >= RITMO_GRABANDO)) { paro.confirmado = !this.cortado; break; }
    }
    return paro;
  }

  /**
   * Empieza un entrenamiento: le pide a la pulsera que guarde la señal completa de movimiento
   * mientras dure. Abre una sesión de captura (81), enciende el envío en vivo (106) y el
   * guardado al historial (105). No se da por hecho que grabe: se mira si llega señal en vivo y
   * si la memoria se llena más rápido. Devuelve {respuestas, aceptadas, enVivo, ritmo, graba, error}.
   */
  async iniciarEntrenamiento({ avisar = () => {} } = {}) {
    if (this.enUso) throw new Error('La pulsera está ocupada. Espera un momento y vuelve a intentar.');
    if (this.cortado || !this.comando) throw new Error('La pulsera no está conectada.');
    this.enUso = true;
    const captura = { tramas: [] };
    this.captura = captura;
    const info = { respuestas: { sesion: null, vivo: null, historial: null }, aceptadas: false, enVivo: 0, ritmo: null, graba: false, error: null };
    try {
      avisar({ fase: 'pidiendo' });
      const p0 = await this._rango(), t0 = performance.now();
      info.respuestas.sesion = (await this._ordenar(w.EMPEZAR_CAPTURA, (s) => w.empezarCaptura(s), 8e3)).resultado;
      await pausa(300);
      info.respuestas.vivo = (await this._ordenar(w.MOVIMIENTO_EN_VIVO, (s) => w.movimientoEnVivo(s, true), 8e3)).resultado;
      await pausa(300);
      info.respuestas.historial = (await this._ordenar(w.MOVIMIENTO_AL_HISTORIAL, (s) => w.movimientoAlHistorial(s, true), 8e3)).resultado;
      avisar({ fase: 'comprobando' });
      await pausa(this.t.gracia + this.t.silencio);
      const p1 = await this._rango();
      info.enVivo = captura.tramas.length;
      info.ritmo = p0 && p1 ? this._paginasEntre(p0, p1) / ((performance.now() - t0) / 1000) : null;
      info.graba = info.enVivo > 0 || info.ritmo >= RITMO_GRABANDO;
    } catch (e) {
      info.error = e && e.message ? e.message : String(e);
    }
    info.aceptadas = Object.values(info.respuestas).some((r) => r === w.EXITO || r === w.PENDIENTE);
    try { await this._guardarCaptura(captura.tramas); } catch { /* lo que llegó en la comprobación no era lo importante */ }
    this.captura = null;
    this.entrenando = !this.cortado;
    this.enUso = false;
    return info;
  }

  /** Termina el entrenamiento: manda parar todo, lo comprueba y guarda lo que quedaba en vivo. */
  async terminarEntrenamiento({ avisar = () => {} } = {}) {
    if (this.enUso) throw new Error('La pulsera está ocupada. Espera un momento y vuelve a intentar.');
    if (this.cortado || !this.comando) throw new Error('La pulsera no está conectada.');
    this.enUso = true;
    this.entrenando = false;
    const captura = { tramas: this.vivo.splice(0) };
    this.captura = captura;
    let paro;
    try {
      avisar({ fase: 'parando' });
      paro = await this._pararMovimiento();
    } catch (e) {
      paro = { confirmado: false, intentos: 0, respuestas: [], despues: 0, ritmo: null, error: e && e.message ? e.message : String(e) };
    }
    try { await this._guardarCaptura(captura.tramas); } catch { /* lo del historial es la copia principal */ }
    this.captura = null;
    this.enUso = false;
    return { ...paro, enVivo: this.vivas };
  }

  /** Guarda lo capturado tal cual, junto al resto del crudo (de ahí se copia a la nube). */
  async _guardarCaptura(tramas) {
    if (!tramas.length) return null;
    const bytes = juntar(tramas);
    const relojes = tramas.filter(w.esMovimiento).map((t) => w.u32(t, 15));
    const clave = await this.almacen.anotarCrudo(bytes.buffer, relojes.length ? Math.min(...relojes) : null, relojes.length ? Math.max(...relojes) : null);
    await this.almacen.integrar([], [], [clave]);          // no trae registros por segundo: solo queda atendido
    return { clave, bytes: bytes.length };
  }

  /**
   * Pide la señal completa durante `segundos`, la guarda y la manda a parar.
   * Devuelve {respuesta, sesion, tramas, paro, guardado, cortada, error}. `respuesta` es lo que
   * contestó la pulsera a la orden de encender (null = no contestó).
   * `conSesion`: abre antes una sesión de captura (81). Solo si el envío solo no dio señal.
   */
  async capturarMovimiento({ segundos = 15, avisar = () => {}, conSesion = false } = {}) {
    if (this.enUso) throw new Error('La pulsera está ocupada bajando su historial. Espera a que termine y vuelve a intentar.');
    if (this.cortado || !this.comando) throw new Error('La pulsera no está conectada.');
    if (!(segundos >= 1 && segundos <= 60)) throw new Error('La captura dura de 1 a 60 segundos.');
    this.enUso = true;
    const captura = { tramas: [] };
    const informe = { respuesta: null, sesion: null, conSesion, tramas: captura.tramas, paro: null, guardado: null, cortada: false, error: null };
    this.captura = captura;
    try {
      avisar({ fase: 'pidiendo' });
      if (conSesion) {
        informe.sesion = (await this._ordenar(w.EMPEZAR_CAPTURA, (s) => w.empezarCaptura(s), 8e3)).resultado;
        await pausa(300);
      }
      const r = await this._ordenar(w.MOVIMIENTO_EN_VIVO, (s) => w.movimientoEnVivo(s, true), 8e3);
      informe.respuesta = r.resultado;
      const inicio = performance.now(), fin = inicio + segundos * 1000;
      while (performance.now() < fin && !this.cortado) {
        if (!captura.tramas.length && performance.now() - inicio > this.t.primera) break;      // no manda nada
        avisar({ fase: 'capturando', tramas: captura.tramas.length, resto: Math.ceil((fin - performance.now()) / 1000) });
        await pausa(250);
      }
    } catch (e) {
      informe.error = e && e.message ? e.message : String(e);
    }
    // Pase lo que pase se manda parar: si la orden de encender llegó pero su respuesta se
    // perdió, la señal está corriendo aunque aquí no se sepa.
    try {
      avisar({ fase: 'parando', tramas: captura.tramas.length });
      informe.paro = await this._pararMovimiento();
    } catch (e) {
      informe.paro = { confirmado: false, intentos: 0, respuestas: [], despues: 0 };
      informe.error = informe.error || (e && e.message ? e.message : String(e));
    }
    informe.cortada = this.cortado;
    try { informe.guardado = await this._guardarCaptura(captura.tramas); } catch { informe.guardado = null; }
    this.captura = null;
    this.enUso = false;
    return informe;
  }

  /** Manda parar otra vez y comprueba el silencio. Para cuando un paro quedó sin confirmar. */
  async pararMovimiento() {
    if (this.enUso) throw new Error('La pulsera está ocupada. Espera un momento y vuelve a intentar.');
    if (this.cortado || !this.comando) throw new Error('La pulsera no está conectada.');
    this.enUso = true;
    this.captura = { tramas: [] };
    try { return await this._pararMovimiento(); } finally { this.captura = null; this.enUso = false; }
  }

  async _pararSolo() {
    this.parando = true;
    this.parosSolos++;
    try {
      while (this.enUso && !this.cortado) await pausa(1000);       // primero termina la bajada o la orden en curso
      if (this.cortado) return;
      const paro = await this.pararMovimiento();
      if (this.alCrudoSuelto) this.alCrudoSuelto({ ...paro, sueltas: this.sueltas });
    } catch { /* se vuelve a intentar con la siguiente trama que nadie pidió */ } finally { this.parando = false; }
  }

  async _rango() {
    const r = await this._pedir(w.RANGO, [0], 12e3);
    if (!r || r.resultado !== w.EXITO || r.cuerpo.length < 61) return null;
    return w.leerRango(r.cuerpo);
  }

  /** Avisa que la conexión se cayó: quien esté esperando datos deja de esperar. */
  cortar() {
    this.cortado = true;
    if (this.vivo.length) this._guardarCaptura(this.vivo.splice(0)).catch(() => {});      // lo que llegó en vivo y no se había guardado
    this.respuestas.poner(null);
    this.datos.poner(null);
  }

  // ───────────────────────────── preparar ──────────────────────────────

  /** Se suscribe al servicio propio, saluda y revisa el reloj. Lanza si algo falla. */
  async preparar() {
    this.comando = await this.servicio.getCharacteristic(w.C_COMANDO);
    for (const uuid of [w.C_RESPUESTA, w.C_EVENTO, w.C_DATOS]) {
      const c = await this.servicio.getCharacteristic(uuid);
      const ensamblador = new w.Ensamblador();
      const alLlegar = (e) => {
        const v = e.target.value;
        for (const trama of ensamblador.recibir(new Uint8Array(v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength)))) {
          if (trama[8] === w.T_RESPUESTA) this.respuestas.poner(w.leerRespuesta(trama));
          else if (trama[8] === w.T_CRUDO) this._alCrudo(trama);         // señal en vivo: no es parte del historial
          else if (uuid === w.C_DATOS) this.datos.poner(trama);
          else if (trama[8] === w.T_EVENTO) {                        // evento en vivo
            const { eventos } = decodificar([trama]);
            if (eventos.length) this.almacen.integrar([], eventos).catch(() => {});
            if (this.alEvento) for (const ev of eventos) this.alEvento(ev, true);
          }
        }
      };
      c.addEventListener('characteristicvaluechanged', alLlegar);
      await c.startNotifications();
      this.canales.push([c, alLlegar]);
    }
    const r = await this._pedir(w.SALUDO, [1]);
    if (!r || r.resultado !== w.EXITO || r.cuerpo.length < 98) throw new Error('La pulsera no respondió al saludo del servicio propio.');
    const saludo = w.leerSaludo(r.cuerpo);
    const ahora = Math.floor(Date.now() / 1000);
    saludo.desfaseS = saludo.reloj - ahora;
    saludo.horaPuesta = false;
    if (Math.abs(saludo.desfaseS) > DESFASE_RELOJ_MAXIMO) {
      // Sin hora válida (p. ej. tras quedarse sin batería) la pulsera no guarda nada.
      await this._escribir(w.ponerReloj(this._siguiente(), ahora));
      saludo.horaPuesta = true;
    }
    return saludo;
  }

  soltar() {
    for (const [c, alLlegar] of this.canales) {
      c.removeEventListener('characteristicvaluechanged', alLlegar);
      c.stopNotifications?.().catch(() => {});
    }
    this.canales = [];
  }

  // ─────────────────────────────── bajar ───────────────────────────────

  /** Guarda un tramo tal cual (a salvo antes de confirmar) y lo suma a la tanda por integrar. */
  async _guardarTramo(tramo, tanda, resultado) {
    if (!tramo.length) return;
    const bytes = juntar(tramo);
    const { registros, eventos } = decodificar(tramo);
    const t0 = registros.length ? registros[0].reloj : null;
    const t1 = registros.length ? registros[registros.length - 1].reloj : null;
    tanda.claves.push(await this.almacen.anotarCrudo(bytes.buffer, t0, t1));
    for (const r of registros) tanda.registros.push(r);
    for (const e of eventos) { tanda.eventos.push(e); if (this.alEvento) this.alEvento(e, false); }
    resultado.registros += registros.length;
    if (t0 != null) {
      resultado.desde = resultado.desde == null ? t0 * 1000 : Math.min(resultado.desde, t0 * 1000);
      resultado.hasta = resultado.hasta == null ? t1 * 1000 : Math.max(resultado.hasta, t1 * 1000);
    }
  }

  async _integrar(tanda) {
    if (!tanda.claves.length) return;
    await this.almacen.integrar(tanda.registros, tanda.eventos, tanda.claves);
    tanda.registros = []; tanda.eventos = []; tanda.claves = [];
  }

  /** Baja todo lo pendiente. Devuelve el estado para mostrar en la app. */
  async bajar(maxMs = 30 * 60e3) {
    if (this.enUso) {            // hay una orden en curso (vibrar, alarma): se intenta en la siguiente vuelta
      return { fase: 'incompleto', registros: 0, desde: null, hasta: null, avance: null, revisado: Date.now(), detalle: 'La pulsera estaba atendiendo otra orden; se revisa en un momento.' };
    }
    this.enUso = true;
    try { return await this._bajar(maxMs); } finally { this.enUso = false; }
  }

  async _bajar(maxMs) {
    const resultado = { fase: 'error', registros: 0, desde: null, hasta: null, avance: null, revisado: Date.now(), detalle: null };
    const antes = await this._rango();
    if (!antes) { resultado.detalle = 'La pulsera no informó cuánto historial tiene.'; return resultado; }
    if (antes.paginasPendientes === 0) { resultado.fase = 'al-dia'; return resultado; }

    this.datos.vaciar();
    const r = await this._pedir(w.PEDIR_HISTORIAL);
    if (!r || r.resultado !== w.EXITO) { resultado.detalle = 'La pulsera no aceptó el pedido de historial.'; return resultado; }

    const tanda = { registros: [], eventos: [], claves: [] };
    const total = antes.paginasTotales || 1;
    const inicio = performance.now();
    let tramo = [], ultimaFicha = null, fase = null, ultimoAviso = 0;
    try {
      while (!fase) {
        if (this.cortado || this.debeParar() || performance.now() - inicio > maxMs) { fase = 'incompleto'; break; }
        const nadaAun = resultado.registros === 0 && !tramo.length && !ultimaFicha;
        const trama = await this.datos.tomar(nadaAun ? this.esperaPrimerDato : this.esperaSilencio);
        if (!trama) { fase = nadaAun && !this.cortado ? 'retenido' : 'incompleto'; break; }
        if (trama[8] !== w.T_META) { tramo.push(trama); continue; }
        const clase = trama[10];
        if (clase === w.META_INICIO) continue;
        if (clase === w.META_FIN && iguales(w.fichaDeFin(trama), ultimaFicha)) continue;   // repitió un fin ya confirmado
        await this._guardarTramo(tramo, tanda, resultado);       // guardar ANTES de confirmar
        tramo = [];
        if (clase === w.META_FIN && this.soloMirar) {
          fase = 'incompleto';
          resultado.detalle = 'Prueba sin confirmar: llegó un tramo y la pulsera lo conserva.';
          break;
        }
        if (clase === w.META_FIN) {
          ultimaFicha = w.fichaDeFin(trama);
          await this._escribir(w.confirmarTramo(this._siguiente(), ultimaFicha));
          const hechas = (((w.u32(ultimaFicha, 0) - antes.paginaRecorte) % total) + total) % total;
          resultado.avance = Math.max(0, Math.min(1, hechas / antes.paginasPendientes));
          if (tanda.claves.length >= TRAMOS_POR_TANDA) await this._integrar(tanda);
          if (performance.now() - ultimoAviso > ENTRE_AVISOS) {
            ultimoAviso = performance.now();
            this.avisar({ ...resultado, fase: 'bajando' });
          }
        } else if (clase === w.META_COMPLETO) fase = 'al-dia';
      }
    } catch (e) {
      // Casi siempre es que se cayó la conexión a media bajada: lo guardado se conserva.
      fase = 'incompleto';
      resultado.detalle = e && e.message ? e.message : String(e);
    } finally {
      await this._integrar(tanda);
    }

    if (fase !== 'al-dia' && !this.cortado) {
      try { await this._pedir(w.ABORTAR_HISTORIAL, [0], 5e3); } catch { /* ya no está */ }
    }
    resultado.fase = fase;
    if (fase === 'al-dia') resultado.avance = 1;
    if (fase === 'retenido') resultado.detalle = 'La pulsera aceptó el pedido pero no entregó nada.';
    else if (fase === 'incompleto' && !resultado.detalle) resultado.detalle = 'Se bajó una parte; se sigue en la próxima vuelta.';
    resultado.revisado = Date.now();
    return resultado;
  }
}
