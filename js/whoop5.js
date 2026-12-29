// Protocolo propio de la WHOOP 5.0 (servicio fd4b0001): tramas, comandos y registros.
// Es la misma lógica que software/puente-ble/puente/whoop5.py, en JavaScript, para que la
// app pueda leer la pulsera sin pasar por la computadora.
//
// Los hechos del protocolo vienen de tether (MIT, vmenon04) y de la documentación de noop y
// OpenStrap; el código es nuestro. Detalle y fuentes: docs/investigacion/whoop-5-protocolo.md.
//
// Solo arma los comandos que hacen falta para LEER el historial: saludo, batería, reloj,
// rango de datos, pedir historial, abortar, confirmar un tramo ya guardado y poner la hora.
// Aparte hay unas pocas órdenes que sí cambian algo, cada una con su propia función: vibrar,
// alarma y la señal completa de movimiento. Cualquier otro comando (recortar, borrar,
// reiniciar, firmware, configuración) se rechaza.

export const SUFIJO = '-cce1-4033-93ce-002d5875f58a';
export const SERVICIO = 'fd4b0001' + SUFIJO;
export const C_COMANDO = 'fd4b0002' + SUFIJO;     // escribir
export const C_RESPUESTA = 'fd4b0003' + SUFIJO;   // notificar: respuestas a comandos
export const C_EVENTO = 'fd4b0004' + SUFIJO;      // notificar: eventos en vivo
export const C_DATOS = 'fd4b0005' + SUFIJO;       // notificar: historial y demás datos

// Servicios estándar de Bluetooth que también ofrece la pulsera. Se escriben con el
// identificador largo porque Bluefy (iPhone) no entiende los nombres cortos ni los números.
export const uuid16 = (n) => `0000${n.toString(16).padStart(4, '0')}-0000-1000-8000-00805f9b34fb`;
export const S_PULSO = uuid16(0x180d), C_PULSO = uuid16(0x2a37);
export const S_BATERIA = uuid16(0x180f), C_BATERIA = uuid16(0x2a19);
export const S_FICHA = uuid16(0x180a);
export const C_FABRICANTE = uuid16(0x2a29), C_MODELO = uuid16(0x2a24), C_FIRMWARE = uuid16(0x2a26), C_HARDWARE = uuid16(0x2a27);

export const T_COMANDO = 35, T_RESPUESTA = 36, T_TIEMPO_REAL = 40, T_CRUDO = 43;
export const T_HISTORIAL = 47, T_EVENTO = 48, T_META = 49, T_CONSOLA = 50;

export const SALUDO = 145, BATERIA = 26, RELOJ = 11, RANGO = 34, PEDIR_HISTORIAL = 22, ABORTAR_HISTORIAL = 20;
const PONER_RELOJ = 10, RESULTADO_HISTORIAL = 23;
export const SOLO_LECTURA = new Set([SALUDO, BATERIA, RELOJ, RANGO, PEDIR_HISTORIAL, ABORTAR_HISTORIAL]);

export const FALLA = 0, EXITO = 1, PENDIENTE = 2, NO_SOPORTADO = 3;
export const META_INICIO = 1, META_FIN = 2, META_COMPLETO = 3;

export const DISPOSICION_SEGUNDO = 18;      // registro de historial de uno por segundo («R18»)
export const LARGO_REGISTRO = 124;
// La marca de sueño de la pulsera. Su programa llama a estos estados WAKE, STILL, SLEEP y UP;
// el último es que se movió o se levantó a media noche (dura al menos 15 minutos).
export const ESTADOS = { 0: 'despierto', 1: 'quieto', 2: 'dormido', 3: 'despierto en la noche' };

/** CRC16-Modbus: reflejado, polinomio 0xA001, inicio 0xFFFF. */
export function crc16(datos, desde = 0, hasta = datos.length) {
  let crc = 0xFFFF;
  for (let i = desde; i < hasta; i++) {
    crc ^= datos[i];
    for (let k = 0; k < 8; k++) crc = crc & 1 ? (crc >>> 1) ^ 0xA001 : crc >>> 1;
  }
  return crc;
}

const TABLA_CRC32 = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

/** CRC32 de zlib. */
export function crc32(datos, desde = 0, hasta = datos.length) {
  let c = 0xFFFFFFFF;
  for (let i = desde; i < hasta; i++) c = TABLA_CRC32[(c ^ datos[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

export const u16 = (b, i) => b[i] | (b[i + 1] << 8);
export const u32 = (b, i) => (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0;

/**
 * Trama completa a partir de su cuerpo. `haciaPulsera` cambia los dos bytes de dirección:
 * la app solo manda tramas hacia la pulsera; el otro sentido sirve para pruebas y para la
 * pulsera simulada.
 */
export function armarTrama(cuerpo, haciaPulsera = true) {
  const relleno = (4 - (cuerpo.length % 4)) % 4;
  const largo = cuerpo.length + relleno;
  const t = new Uint8Array(8 + largo + 4);
  t[0] = 0xAA; t[1] = 0x01;
  t[2] = (largo + 4) & 0xFF; t[3] = (largo + 4) >> 8;
  t[4] = haciaPulsera ? 0 : 1; t[5] = haciaPulsera ? 1 : 0;
  const c16 = crc16(t, 0, 6);
  t[6] = c16 & 0xFF; t[7] = c16 >> 8;
  t.set(cuerpo, 8);
  const c32 = crc32(t, 8, 8 + largo);
  t[8 + largo] = c32 & 0xFF; t[9 + largo] = (c32 >>> 8) & 0xFF; t[10 + largo] = (c32 >>> 16) & 0xFF; t[11 + largo] = c32 >>> 24;
  return t;
}

function comando(secuencia, numero, argumentos) {
  const cuerpo = new Uint8Array(3 + argumentos.length);
  cuerpo[0] = T_COMANDO; cuerpo[1] = secuencia & 0xFF; cuerpo[2] = numero;
  cuerpo.set(argumentos, 3);
  return armarTrama(cuerpo);
}

/** Trama de un comando de solo lectura. */
export function armar(secuencia, numero, argumentos = [0]) {
  if (!SOLO_LECTURA.has(numero)) throw new Error(`comando ${numero} no permitido`);
  return comando(secuencia, numero, argumentos);
}

/**
 * Le dice a la pulsera que el tramo que acaba de mandar ya está guardado. `ficha` son los
 * 8 bytes que trae el fin de tramo. Al recibirla, la pulsera suelta ese tramo y manda el
 * siguiente: por eso se llama SOLO después de guardar.
 */
export function confirmarTramo(secuencia, ficha) {
  if (ficha.length !== 8) throw new Error('la ficha de un fin de tramo mide 8 bytes');
  return comando(secuencia, RESULTADO_HISTORIAL, [1, ...ficha]);
}

/** Pone la hora de la pulsera (segundos Unix). Sin hora válida no guarda historial. */
export function ponerReloj(secuencia, unix) {
  return comando(secuencia, PONER_RELOJ, [unix & 0xFF, (unix >>> 8) & 0xFF, (unix >>> 16) & 0xFF, (unix >>> 24) & 0xFF, 0, 0, 0, 0]);
}

// ───────────── órdenes que sí cambian algo en la pulsera: vibración y alarma ─────────────
// Formatos tomados de proyectos abiertos (docs/investigacion/whoop-5-protocolo.md, sección 9).
// Hay una función por orden, y nada más: así ningún otro comando sale de aquí por accidente.
// A propósito NO están «probar alarma» (68: borra la alarma guardada), «quitar todas» (69
// con FF) ni «detener vibración» (122: sin probar en la 5.0).

export const VIBRAR = 19, PONER_ALARMA = 66, LEER_ALARMA = 67, QUITAR_ALARMA = 69;
export const CASILLAS_DE_ALARMA = 6;                 // la pulsera guarda hasta seis alarmas, numeradas de 1 a 6

// Los ocho bytes de «efecto» son la secuencia del chip que mueve el motor (TI DRV2625): cada
// uno es un efecto de su biblioteca (1 a 127) o, con el bit alto encendido, una pausa de
// (valor − 128) × 10 ms. El patrón de fábrica es 47 («zumbido al 100 %») y una pausa de
// 240 ms. La biblioteca trae el mismo zumbido más suave: 48, 49, 50 y 51 (80, 60, 40 y 20 %).
// Con el de fábrica vibran las pulseras reales; los más suaves salen de la hoja de datos del
// chip y ningún proyecto los ha documentado en una WHOOP.
export const INTENSIDADES = [100, 80, 60, 40, 20];
const PAUSA_240_MS = 0x98;
function efectos(intensidad) {
  const n = INTENSIDADES.indexOf(intensidad);
  if (n < 0) throw new Error('la intensidad de la vibración es 100, 80, 60, 40 o 20');
  return [47 + n, PAUSA_240_MS, 0, 0, 0, 0, 0, 0];
}

/** Segundo byte de la respuesta a vibrar y a las órdenes de alarma. */
export const ESTADOS_DE_ORDEN = {
  0: 'desconocido', 1: 'aceptada', 2: 'efecto inválido', 3: 'repeticiones inválidas', 4: 'duración inválida',
  5: 'se reprodujo', 6: 'falló', 7: 'se agotó el tiempo', 8: 'la pulsera estaba ocupada', 9: 'detenida',
  10: 'hora de alarma inválida', 11: 'casilla de alarma inválida', 12: 'último dato fuera de rango',
};

/** Eventos de la pulsera que tienen que ver con alarmas y vibración. */
export const EV_DOBLE_GOLPE = 14, EV_ALARMA_GUARDADA = 56, EV_ALARMA_SONO = 57, EV_ALARMA_PROBADA = 58;
export const EV_ALARMA_QUITADA = 59, EV_VIBRO = 60, EV_VIBRACION_TERMINO = 100;

const casillaValida = (c) => Number.isInteger(c) && c >= 1 && c <= CASILLAS_DE_ALARMA;

/** Vibra ahora, `pulsos` veces (1 a 8), con la fuerza `intensidad` (ver INTENSIDADES). */
export function vibrar(secuencia, pulsos = 1, intensidad = 100) {
  if (!Number.isInteger(pulsos) || pulsos < 1 || pulsos > 8) throw new Error('la vibración admite de 1 a 8 pulsos');
  return comando(secuencia, VIBRAR, [1, ...efectos(intensidad), 0, 0, pulsos - 1]);
}

/**
 * Guarda una alarma en la casilla `casilla` (1 a 6) para el instante `unix` (segundos, hora
 * universal). Suena una vez, hasta `duracionS` segundos (30 a 120) o hasta el doble golpe, y
 * se borra sola. La pulsera compara contra su propio reloj y rechaza una hora ya pasada.
 * `intensidad` es la fuerza con que vibrará (ver INTENSIDADES).
 */
export function ponerAlarma(secuencia, casilla, unix, duracionS = 30, intensidad = 100) {
  if (!casillaValida(casilla)) throw new Error('la casilla de alarma va de 1 a 6');
  if (!Number.isInteger(unix) || unix < 1_577_836_800 || unix > 0xFFFFFFFF) throw new Error('hora de alarma inválida');
  if (!Number.isInteger(duracionS) || duracionS < 30 || duracionS > 120) throw new Error('la alarma dura de 30 a 120 segundos');
  return comando(secuencia, PONER_ALARMA, [4, casilla, unix & 0xFF, (unix >>> 8) & 0xFF, (unix >>> 16) & 0xFF, (unix >>> 24) & 0xFF, 0, 0,
    ...efectos(intensidad), 0, 0, 7, duracionS, 0]);
}

/** Pregunta qué alarma hay en una casilla. */
export function leerAlarma(secuencia, casilla) {
  if (!casillaValida(casilla)) throw new Error('la casilla de alarma va de 1 a 6');
  return comando(secuencia, LEER_ALARMA, [4, casilla]);
}

/** Borra la alarma de una casilla (solo esa). */
export function quitarAlarma(secuencia, casilla) {
  if (!casillaValida(casilla)) throw new Error('la casilla de alarma va de 1 a 6');
  return comando(secuencia, QUITAR_ALARMA, [2, casilla]);
}

// ───────── señal completa del acelerómetro y del giroscopio (en pruebas, sin probar en una pulsera real) ─────────
// La pulsera mide a 100 muestras por segundo pero en el historial solo guarda un resumen. Si se
// le pide, manda la señal completa en vivo: una trama por segundo (tipo 43, disposición 21) con
// 100 muestras de cada eje. Formatos leídos en noop, OpenStrap y Dofek
// (docs/investigacion/whoop-5-protocolo.md, sección 12).
// Hay tres órdenes: encender o apagar el envío en vivo, y abrir o cerrar una sesión de
// captura. Las fuentes no coinciden en si la sesión hace falta: noop dice que sin ella la
// pulsera acepta la orden de envío pero no manda nada; OpenStrap y Dofek mandan solo el envío.
// Ojo con «abrir sesión» (81): si el paro se pierde, la pulsera sigue capturando hasta un día
// entero, así que quien la use debe cerrar siempre y comprobar que la señal dejó de llegar.
// «Guardar al historial» (105) hace que la pulsera escriba la señal en su memoria aunque el
// teléfono no esté: sale después con el historial. Sigue hasta que se apaga o la pulsera se reinicia.
// A propósito NO están las del sensor óptico (107, 108), la del giroscopio (150) ni las que
// dejan ajustes permanentes (153, 154, 119, 120).

export const MOVIMIENTO_EN_VIVO = 106, MOVIMIENTO_AL_HISTORIAL = 105, EMPEZAR_CAPTURA = 81, PARAR_CAPTURA = 82;
export const DISPOSICION_MOVIMIENTO = 21, LARGO_MOVIMIENTO = 1244;
const MUESTRAS_POR_TRAMA = 100;
const ACEL_POR_G = 4096;                    // valor crudo que equivale a 1 g
const GIRO_A_GRADOS = 2000 / 32768;         // grados por segundo por unidad cruda (convención; nadie la ha medido)

/** Enciende (`true`) o apaga (`false`) el envío en vivo de la señal de movimiento. */
export function movimientoEnVivo(secuencia, encender) {
  if (typeof encender !== 'boolean') throw new Error('hay que decir si el envío en vivo se enciende o se apaga');
  return comando(secuencia, MOVIMIENTO_EN_VIVO, [1, encender ? 1 : 0]);
}

/** Enciende (`true`) o apaga (`false`) que la pulsera guarde la señal de movimiento en su memoria. */
export function movimientoAlHistorial(secuencia, encender) {
  if (typeof encender !== 'boolean') throw new Error('hay que decir si el guardado al historial se enciende o se apaga');
  return comando(secuencia, MOVIMIENTO_AL_HISTORIAL, [1, encender ? 1 : 0]);
}

/** Abre una sesión de captura cruda (la forma probada por noop en una pulsera real: sin duración). */
export function empezarCaptura(secuencia) {
  return comando(secuencia, EMPEZAR_CAPTURA, [1]);
}

/** Cierra cualquier sesión de captura cruda que la pulsera tenga abierta. */
export function pararCaptura(secuencia) {
  return comando(secuencia, PARAR_CAPTURA, [1]);
}

/** ¿Es una trama de señal de movimiento? Vale en vivo (tipo 43) y dentro del historial (tipo 47). */
export function esMovimiento(trama) {
  return (trama[8] === T_CRUDO || trama[8] === T_HISTORIAL) && trama[9] === DISPOSICION_MOVIMIENTO && trama.length >= LARGO_MOVIMIENTO;
}

const i16 = (b, i) => { const v = u16(b, i); return v > 32767 ? v - 65536 : v; };

/**
 * Un segundo de señal de movimiento: acelerómetro en g y giroscopio en grados por segundo.
 * Cada sensor dice cuántas muestras trae (hasta 100); solo se leen esas.
 */
export function leerMovimiento(trama) {
  const eje = (inicio, cuantas, factor) => { const v = new Float32Array(cuantas); for (let k = 0; k < cuantas; k++) v[k] = i16(trama, inicio + 2 * k) * factor; return v; };
  const nAcel = Math.min(u16(trama, 24), MUESTRAS_POR_TRAMA), nGiro = Math.min(u16(trama, 630), MUESTRAS_POR_TRAMA);
  return {
    enVivo: trama[8] === T_CRUDO,
    numero: u32(trama, 11),                               // número de registro
    reloj: u32(trama, 15),                                // segundos Unix, reloj de la pulsera
    fraccion: u16(trama, 19) / 32768,                     // fracción de segundo en que empieza
    acel: { n: nAcel, x: eje(28, nAcel, 1 / ACEL_POR_G), y: eje(228, nAcel, 1 / ACEL_POR_G), z: eje(428, nAcel, 1 / ACEL_POR_G) },
    giro: { n: nGiro, x: eje(640, nGiro, GIRO_A_GRADOS), y: eje(840, nGiro, GIRO_A_GRADOS), z: eje(1040, nGiro, GIRO_A_GRADOS) },
  };
}

/** Junta notificaciones en tramas completas y válidas (una trama puede venir partida). */
export class Ensamblador {
  constructor() {
    this.pendiente = new Uint8Array(0);
    this.descartados = 0;
  }

  recibir(datos) {
    let b;
    if (this.pendiente.length) {
      b = new Uint8Array(this.pendiente.length + datos.length);
      b.set(this.pendiente); b.set(datos, this.pendiente.length);
    } else b = datos;
    const tramas = [];
    let p = 0;
    for (;;) {
      let i = -1;
      for (let k = p; k + 1 < b.length; k++) if (b[k] === 0xAA && b[k + 1] === 0x01) { i = k; break; }
      if (i < 0) {
        const guardar = b.length > p && b[b.length - 1] === 0xAA ? 1 : 0;
        this.descartados += b.length - p - guardar;
        p = b.length - guardar;
        break;
      }
      this.descartados += i - p;
      p = i;
      if (b.length - p < 8) break;
      const total = u16(b, p + 2) + 8;
      if (total < 16 || total > 4096 || (total - 12) % 4 || crc16(b, p, p + 6) !== u16(b, p + 6)) {
        this.descartados++; p++;
        continue;
      }
      if (b.length - p < total) break;
      if (crc32(b, p + 8, p + total - 4) !== u32(b, p + total - 4)) {
        this.descartados++; p++;
        continue;
      }
      tramas.push(b.slice(p, p + total));
      p += total;
    }
    this.pendiente = b.slice(p);
    return tramas;
  }
}

export function leerRespuesta(trama) {
  return { secuencia: trama[9], comando: trama[10], origen: trama[11], resultado: trama[12], cuerpo: trama.subarray(13, trama.length - 4) };
}

/** Respuesta al saludo (107 bytes). El número de serie se deja fuera a propósito. */
export function leerSaludo(cuerpo) {
  return {
    bateriaPct: u32(cuerpo, 1) / 10,
    reloj: u32(cuerpo, 6),
    firmware: `${cuerpo[91]}.${cuerpo[92]}.${cuerpo[93]}.${u32(cuerpo, 94)}`,
  };
}

/** Respuesta al rango de datos (65 bytes): por dónde van los punteros del historial. */
export function leerRango(cuerpo) {
  const r = {
    paginaLectura: u32(cuerpo, 5),
    paginaEscritura: u32(cuerpo, 9),
    paginaRecorte: u32(cuerpo, 13),
    vuelta: u32(cuerpo, 17),
    paginasTotales: u32(cuerpo, 21),
    relojRecorte: u32(cuerpo, 41),
    relojMasNuevo: u32(cuerpo, 57),
  };
  const total = r.paginasTotales || 1;
  r.paginasPendientes = (((r.paginaEscritura - r.paginaRecorte) % total) + total) % total;
  return r;
}

export function esRegistroSegundo(trama) {
  return trama[8] === T_HISTORIAL && trama[9] === DISPOSICION_SEGUNDO && trama.length >= LARGO_REGISTRO;
}

const vistaFlotante = new DataView(new ArrayBuffer(4));

/** Registro de historial de un segundo (disposición 18, 124 bytes). */
export function leerRegistro(trama) {
  const n = Math.min(trama[23], 4);
  const rr = [];
  for (let k = 0; k < n; k++) { const v = u16(trama, 24 + 2 * k); if (v) rr.push(v); }
  for (let k = 0; k < 4; k++) vistaFlotante.setUint8(k, trama[41 + k]);
  const temp = u16(trama, 73) / 100;
  return {
    reloj: u32(trama, 15),                                // segundos Unix, reloj de la pulsera
    pulso: trama[22],                                     // 0 = sin lectura
    rr,                                                   // milisegundos
    movimiento: vistaFlotante.getFloat32(0, true),        // aceleración dinámica, g
    pasos: u16(trama, 57),                                // contador; se reinicia al ponérsela
    actividad: trama[63],                                 // 0 quieto, 1 caminar, 2 correr, 255 nada
    tempPiel: temp >= 5 && temp <= 45 ? temp : null,      // °C
    estado: (trama[81] >> 4) & 3,                         // ver ESTADOS
  };
}

export function leerMeta(trama) {
  return { clase: trama[10], reloj: u32(trama, 11) };
}

/** Los 8 bytes del fin de tramo que hay que devolver para confirmarlo. */
export function fichaDeFin(trama) {
  return trama.slice(21, 29);
}

/** Evento: qué pasó, cuándo (reloj de la pulsera) y los datos que trae, si trae. */
export function leerEvento(trama) {
  const largo = trama.length >= 24 ? Math.min(u16(trama, 18), trama.length - 24) : 0;
  return { id: u16(trama, 10), reloj: u32(trama, 12), datos: trama.subarray(20, 20 + Math.max(0, largo)) };
}

export const aHex = (b) => Array.from(b, (v) => v.toString(16).padStart(2, '0')).join('');
