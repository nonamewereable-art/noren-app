// Resumen del día al estilo de las apps de pulseras: sueño, recuperación y carga.
//
// Son estimaciones PROPIAS de NOREN, hechas con lo que la pulsera guarda cada segundo.
// No son las fórmulas de WHOOP (no son públicas) y no son un diagnóstico médico.
//
// Qué se calcula y cómo (lo mismo que explica la app en «Cómo se calcula»):
//
//   Sueño         La pulsera marca cada segundo con uno de cuatro estados: despierto, quieto,
//                 dormido o despierto en la noche (se movió o se levantó; tarda al menos 15
//                 minutos quieta en volver a marcar dormido). Un minuto cuenta como dormido
//                 si lo estuvo al menos la mitad. Una noche va del primer minuto dormido al
//                 último: los ratos despierto en la noche quedan dentro, duren lo que duren,
//                 y también levantarse del todo hasta una hora. El sueño principal es la
//                 noche con más minutos dormidos entre las 18:00 de la víspera y las 18:00
//                 del día. El porcentaje es lo dormido contra lo que la persona dice necesitar.
//   HRV nocturna  Mediana del RMSSD de los tramos de 5 minutos dentro del sueño principal.
//   Pulso en reposo  El promedio más bajo de 5 minutos seguidos dentro del sueño principal.
//   Recuperación  Compara la noche con las noches anteriores (hasta 14): HRV (60 %), pulso
//                 en reposo (25 %) y sueño (15 %). En tu nivel habitual da cerca de 60 %.
//                 Necesita al menos 3 noches anteriores.
//   Carga         Suma de minutos del día según qué tan arriba del reposo estuvo el pulso
//                 (zonas por porcentaje de la reserva de pulso), llevada a una escala de 0 a 21
//                 que crece cada vez más despacio.

export const AJUSTES_BASE = { pulsoMaximo: 185, horasDeSueno: 8 };
export const NOCHES_PARA_CALIBRAR = 3;
const HORA = 3600e3;
// Súbela cuando cambie una fórmula: la copia en Drive vuelve a mandar los resúmenes de los días recientes.
export const VERSION_DEL_CALCULO = 2;
const FUERA_MAXIMO_MIN = 60;        // levantado del todo hasta este tiempo, y de vuelta a dormir, sigue siendo la misma noche
const SUENO_MINIMO_MIN = 60;        // menos que esto no cuenta como noche
const SIESTA_MINIMA_MIN = 20;

// Zonas por porcentaje de la reserva de pulso (entre reposo y máximo) y cuánto pesa un minuto en cada una.
export const ZONAS = [
  { nombre: 'Ligera', desde: 0.30, peso: 0.25 },
  { nombre: 'Zona 1', desde: 0.50, peso: 1 },
  { nombre: 'Zona 2', desde: 0.60, peso: 2 },
  { nombre: 'Zona 3', desde: 0.70, peso: 3 },
  { nombre: 'Zona 4', desde: 0.80, peso: 4 },
  { nombre: 'Zona 5', desde: 0.90, peso: 5 },
];
const ESCALA_CARGA = 250;           // con esta suma de minutos la carga llega a 13.3 de 21

const mediana = (v) => {
  if (!v.length) return null;
  const o = [...v].sort((a, b) => a - b), m = o.length >> 1;
  return o.length % 2 ? o[m] : (o[m - 1] + o[m]) / 2;
};
const media = (v) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : null);
const desviacion = (v) => {
  if (v.length < 2) return 0;
  const m = media(v);
  return Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / (v.length - 1));
};
const acotar = (v, a, b) => Math.max(a, Math.min(b, v));

/**
 * Periodos de sueño en los minutos [a, b) de `m` (resumen por minuto).
 *
 * La pulsera pasa de dormido a «despierto en la noche» cuando la persona se mueve o se
 * levanta, y solo vuelve a marcar dormido tras 15 minutos quieta. Esos ratos (`m.lev`)
 * no terminan la noche por largos que sean: la termina que la pulsera marque despierto
 * del todo (o que falten datos) por más de FUERA_MAXIMO_MIN.
 */
export function periodosDeSueno(m, a, b) {
  const periodos = [];
  let actual = null, pausa = 0, fuera = 0;
  for (let i = a; i < b; i++) {
    const dormido = m.dorm[i] >= 30;
    if (dormido) {
      if (!actual) actual = { inicio: i, fin: i + 1, dormido: 0, despertares: 0 };
      else if (pausa) actual.despertares++;
      actual.dormido++; actual.fin = i + 1; pausa = 0; fuera = 0;
    } else if (actual) {
      pausa++;
      const enLaNoche = m.lev && m.dorm[i] + m.lev[i] >= 30;
      fuera = enLaNoche ? 0 : fuera + 1;
      if (fuera > FUERA_MAXIMO_MIN) { periodos.push(actual); actual = null; pausa = 0; fuera = 0; }
    }
  }
  if (actual) periodos.push(actual);
  return periodos;
}

/** El promedio más bajo de `ventana` minutos seguidos con pulso, entre los minutos [a, b). */
function pulsoMasBajo(m, a, b, ventana = 5) {
  let mejor = null;
  for (let i = a; i + ventana <= b; i++) {
    let suma = 0, n = 0;
    for (let k = i; k < i + ventana; k++) if (m.con[k] >= 20) { suma += m.prom[k]; n++; }
    if (n === ventana && (mejor == null || suma / n < mejor)) mejor = suma / n;
  }
  return mejor;
}

/** Pasos del rango: suma lo que avanzó el contador de la pulsera, que se reinicia al ponérsela. */
function contarPasos(m, a, b) {
  let pasos = 0, previo = null;
  for (let i = a; i < b; i++) {
    if (!m.his[i]) continue;
    const v = m.pasosFin[i];
    if (previo != null) pasos += v >= previo ? v - previo : v;
    previo = v;
  }
  return pasos;
}

/** Carga del día (0 a 21) con los minutos [a, b). */
export function cargaDelDia(m, a, b, reposo, maximo) {
  const minutos = ZONAS.map(() => 0);
  let suma = 0, pico = 0, conPulso = 0;
  const reserva = Math.max(20, maximo - reposo);
  for (let i = a; i < b; i++) {
    if (m.con[i] < 20) continue;
    conPulso++;
    if (m.max[i] > pico) pico = m.max[i];
    const parte = (m.prom[i] - reposo) / reserva;
    let z = -1;
    for (let k = 0; k < ZONAS.length; k++) if (parte >= ZONAS[k].desde) z = k;
    if (z < 0) continue;
    minutos[z]++; suma += ZONAS[z].peso;
  }
  return { valor: conPulso ? 21 * (1 - Math.exp(-suma / ESCALA_CARGA)) : null, suma, minutos, pico: pico || null, reposo, maximo };
}

/**
 * Resumen de un día. `dia` es la medianoche local (ms). `fuente` ofrece minutos(desde, hasta)
 * y hrv5(desde, hasta). `reposoPrevio` se usa para la carga si esa noche no hubo sueño medido.
 */
export async function resumenDelDia(fuente, dia, ajustes = AJUSTES_BASE, reposoPrevio = null) {
  const desde = dia - 6 * HORA, hasta = dia + 24 * HORA;
  const [m, hrv] = await Promise.all([fuente.minutos(desde, hasta), fuente.hrv5(desde, hasta)]);
  const aDia = Math.round((dia - m.t0) / 60000), bDia = m.n;                 // el día de calendario
  const bNoche = Math.round((dia + 18 * HORA - m.t0) / 60000);               // el sueño se busca hasta las 18:00

  const r = { dia, registradoMin: 0, pasos: contarPasos(m, aDia, bDia), sueno: null, noche: null, carga: null, minutos: m, aDia, bDia };
  for (let i = aDia; i < bDia; i++) if (m.seg[i] >= 30) r.registradoMin++;

  const periodos = periodosDeSueno(m, 0, bNoche);
  const principal = periodos.reduce((a, p) => (!a || p.dormido > a.dormido ? p : a), null);
  if (principal && principal.dormido >= SUENO_MINIMO_MIN) {
    const necesidadMin = Math.round(ajustes.horasDeSueno * 60);
    const enCama = principal.fin - principal.inicio;
    r.sueno = {
      inicio: m.t0 + principal.inicio * 60000, fin: m.t0 + principal.fin * 60000,
      dormidoMin: principal.dormido, enCamaMin: enCama, despiertoMin: enCama - principal.dormido,
      eficiencia: principal.dormido / enCama, despertares: principal.despertares,
      siestasMin: periodos.filter((p) => p !== principal && p.dormido >= SIESTA_MINIMA_MIN).reduce((n, p) => n + p.dormido, 0),
      necesidadMin, pct: Math.min(100, Math.round((100 * principal.dormido) / necesidadMin)),
      a: principal.inicio, b: principal.fin,
    };
    const enSueno = [];
    for (let i = 0; i < hrv.x.length; i++) if (hrv.x[i] >= r.sueno.inicio && hrv.x[i] < r.sueno.fin) enSueno.push(hrv.y[i]);
    let sTemp = 0, nTemp = 0;
    for (let i = principal.inicio; i < principal.fin; i++) if (m.temp[i] > 0) { sTemp += m.temp[i]; nTemp++; }
    r.noche = {
      hrv: enSueno.length >= 3 ? mediana(enSueno) : null, tramosHrv: enSueno.length,
      pulsoReposo: pulsoMasBajo(m, principal.inicio, principal.fin),
      temp: nTemp ? sTemp / nTemp : null,
    };
  }

  const reposo = (r.noche && r.noche.pulsoReposo) || reposoPrevio || 60;
  r.carga = cargaDelDia(m, aDia, bDia, reposo, ajustes.pulsoMaximo);
  return r;
}

/**
 * Recuperación de `hoy` (0 a 100) contra las noches de `previos` (resúmenes de días anteriores).
 * Devuelve también las referencias, para mostrar «contra tu habitual».
 */
export function recuperacion(hoy, previos) {
  const noches = previos.filter((p) => p && p.noche && p.noche.hrv > 0 && p.noche.pulsoReposo > 0);
  const base = {
    noches: noches.length,
    hrv: noches.length ? Math.exp(media(noches.map((p) => Math.log(p.noche.hrv)))) : null,
    pulsoReposo: noches.length ? media(noches.map((p) => p.noche.pulsoReposo)) : null,
    temp: media(noches.filter((p) => p.noche.temp > 0).map((p) => p.noche.temp)),
  };
  if (!hoy || !hoy.noche || !(hoy.noche.hrv > 0) || !(hoy.noche.pulsoReposo > 0)) return { valor: null, motivo: 'sin-noche', base };
  if (noches.length < NOCHES_PARA_CALIBRAR) return { valor: null, motivo: 'calibrando', faltan: NOCHES_PARA_CALIBRAR - noches.length, base };

  const logs = noches.map((p) => Math.log(p.noche.hrv));
  const zHrv = (Math.log(hoy.noche.hrv) - media(logs)) / Math.max(0.12, desviacion(logs));
  const reposos = noches.map((p) => p.noche.pulsoReposo);
  const zReposo = -(hoy.noche.pulsoReposo - media(reposos)) / Math.max(2, desviacion(reposos));
  const zSueno = hoy.sueno ? acotar((Math.min(1.1, hoy.sueno.dormidoMin / hoy.sueno.necesidadMin) - 0.85) / 0.15, -2, 1) : 0;
  const z = 0.6 * acotar(zHrv, -3, 3) + 0.25 * acotar(zReposo, -3, 3) + 0.15 * zSueno;
  return { valor: Math.round(100 / (1 + Math.exp(-(0.35 + 0.9 * z)))), partes: { zHrv, zReposo, zSueno }, base };
}

/** Texto corto para una carga de 0 a 21. */
export function nivelDeCarga(valor) {
  if (valor == null) return '';
  return valor < 6 ? 'ligera' : valor < 11 ? 'moderada' : valor < 16 ? 'alta' : 'muy alta';
}
