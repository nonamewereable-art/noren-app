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

import * as w from './whoop5.js?v=20261225-2113';

const ESPERA_PRIMER_DATO = 25e3;     // sin que llegue nada tras pedir: retenido
const ESPERA_SILENCIO = 30e3;        // silencio a media descarga: se corta y se sigue luego
const DESFASE_RELOJ_MAXIMO = 60;     // s; más que esto y se pone la hora de la pulsera
const RELOJ_MINIMO = 1_577_836_800;  // 2020-01-01: antes de esto el reloj de la pulsera no es válido
const TRAMOS_POR_TANDA = 30;         // cada cuántos tramos se pasan a los bloques por hora
const ENTRE_AVISOS = 700;            // ms entre avisos de avance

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
  constructor({ servicio, almacen, avisar, debeParar, tiempos = {}, soloMirar = false, alEvento = null }) {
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
    try {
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
    } finally {
      this.enUso = false;
    }
  }

  async _rango() {
    const r = await this._pedir(w.RANGO, [0], 12e3);
    if (!r || r.resultado !== w.EXITO || r.cuerpo.length < 61) return null;
    return w.leerRango(r.cuerpo);
  }

  /** Avisa que la conexión se cayó: quien esté esperando datos deja de esperar. */
  cortar() {
    this.cortado = true;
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
    const bytes = new Uint8Array(tramo.reduce((n, t) => n + t.length, 0));
    tramo.reduce((p, t) => { bytes.set(t, p); return p + t.length; }, 0);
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
