// Copia en la nube. Manda lo guardado en este aparato a un guion de Google (Apps Script)
// instalado en la cuenta del dueño de los datos, que lo deja en su Drive:
//   - un archivo CSV por día, con un renglón por segundo
//   - una hoja de cálculo con un renglón por día (el resumen)
// El guion está en nube/guion-drive.gs y la guía para instalarlo, en nube/guia.html.
//
// La dirección del guion y la clave se guardan solo en este aparato (cajón «meta») y viajan
// en el cuerpo del envío, nunca en la dirección. Este aparato sigue guardando todo: Drive es
// la copia, no el único lugar.

const DIAS_RECIENTES = 16;        // estos se revisan siempre; los más viejos, solo si nunca se subieron
const BYTES_POR_ARCHIVO = 4 * 1024 * 1024;     // los registros completos se suben en archivos de hasta 4 MB
const URL_DE_GUION = /^https:\/\/script\.google\.com\/(?:a\/macros\/[^/]+|macros)\/s\/[\w-]+\/exec$/;

const MENSAJES = {
  clave: 'La clave no coincide con la del guion.',
  'sin-clave': 'El guion todavía tiene la clave de ejemplo. Cámbiala en el guion, guárdalo y vuelve a implementarlo como versión nueva.',
  grande: 'El envío fue demasiado grande para el guion.',
};

const dos = (n) => (n < 10 ? '0' : '') + n;
const inicioDelDia = (ms) => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); };
const otroDia = (ms, cuantos) => { const d = new Date(ms); d.setDate(d.getDate() + cuantos); return d.getTime(); };
const soloHttps = (u) => (typeof u === 'string' && /^https:\/\//.test(u) ? u : null);

/** Fecha local de un instante, como AAAA-MM-DD (así se llaman los archivos). */
export function fechaLocal(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${dos(d.getMonth() + 1)}-${dos(d.getDate())}`;
}

export const esDireccionDeGuion = (u) => URL_DE_GUION.test(u);

function aBase64(bytes) {
  let texto = '';
  for (let i = 0; i < bytes.length; i += 0x8000) texto += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(texto);
}

/** Nombre de un archivo de registros completos: cuándo empieza (hora local) y su número de tramo. */
function nombreDeCrudo(fila) {
  const d = new Date(fila.desde != null ? fila.desde * 1000 : fila.t);
  return `${fechaLocal(d.getTime())}_${dos(d.getHours())}${dos(d.getMinutes())}${dos(d.getSeconds())}_n${String(fila.n).padStart(7, '0')}.bin`;
}

export class Nube extends EventTarget {
  /**
   * `almacen`: el de este aparato. `resumir(dias)`: devuelve {hoja, encabezados, filas} con
   * el resumen de esos días (medianoches locales). `calculo`: versión de las fórmulas del
   * resumen; cuando cambia, los renglones de los días recientes se mandan otra vez.
   * `pedir`: fetch. `direccionValida`: qué direcciones se aceptan (las pruebas usan un
   * guion simulado en esta computadora).
   */
  constructor({ almacen, resumir = null, calculo = null, pedir = (...a) => fetch(...a), ahora = Date.now, direccionValida = esDireccionDeGuion }) {
    super();
    Object.assign(this, { almacen, resumir, calculo, pedir, ahora, direccionValida });
    this.config = null;
    this.enCurso = null;
    this.e = { fase: 'sin-configurar', detalle: null, ultima: null, dias: 0, hechos: 0, total: 0, carpetaUrl: null, libroUrl: null, conCrudo: true, crudoBytes: 0, parte: null };
  }

  get configurada() { return Boolean(this.config); }

  async cargar() {
    const c = await this.almacen.leer('nube');
    this.config = c && c.url && c.clave ? { subido: {}, ...c } : null;
    this._alDia();
  }

  _alDia() {
    const c = this.config;
    Object.assign(this.e, c
      ? { fase: c.ultima ? 'al-dia' : 'lista', detalle: null, ultima: c.ultima || null, dias: Object.keys(c.subido).length, carpetaUrl: c.carpetaUrl, libroUrl: c.libroUrl,
        conCrudo: c.crudo !== false, crudoBytes: c.crudoBytes || 0, parte: null }
      : { fase: 'sin-configurar', detalle: null, ultima: null, dias: 0, hechos: 0, total: 0, carpetaUrl: null, libroUrl: null, conCrudo: true, crudoBytes: 0, parte: null });
  }

  /** Subir o no los registros completos, tal como los manda la pulsera (unos 11 MB por día). */
  async ponerCrudo(si) {
    if (!this.config) return;
    this.config.crudo = Boolean(si);
    await this.almacen.poner('nube', this.config);
    this._cambiar({ conCrudo: this.config.crudo });
  }

  _cambiar(cambios) {
    Object.assign(this.e, cambios);
    this.dispatchEvent(new CustomEvent('estado', { detail: { ...this.e } }));
  }

  async _llamar({ url, clave }, cuerpo) {
    let r;
    try {
      r = await this.pedir(url, {
        method: 'POST', body: JSON.stringify({ clave, ...cuerpo }),
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },      // así el navegador no pide permiso previo
        redirect: 'follow', credentials: 'omit', cache: 'no-store',
      });
    } catch (e) {
      // El navegador no dice por qué falló. Se pregunta otra vez sin pedir permiso de lectura:
      // si eso sí llega, hay internet y el guion existe, pero no deja leer su respuesta, que
      // es lo que pasa cuando pide iniciar sesión (no quedó abierto a «Cualquier usuario»).
      const detalle = e && e.message ? e.message : String(e);
      let llega = false;
      try { await this.pedir(url, { method: 'GET', mode: 'no-cors', credentials: 'omit', cache: 'no-store' }); llega = true; } catch { /* tampoco */ }
      throw new Error(llega
        ? `El guion está ahí, pero no dejó leer su respuesta (${detalle}). Casi siempre es porque en «Quién tiene acceso» no quedó «Cualquier usuario». En el editor del guion: Implementar → Gestionar implementaciones → lápiz → Quién tiene acceso: Cualquier usuario → Versión: Nueva versión → Implementar. Para comprobarlo, abre la dirección en una ventana privada del navegador: debe mostrar {"ok":true…}.`
        : `No hubo respuesta del guion (${detalle}). Revisa tu conexión a internet y que la dirección esté completa.`);
    }
    let datos = null;
    try { datos = JSON.parse(await r.text()); } catch { /* no respondió JSON */ }
    if (!datos || typeof datos.ok !== 'boolean') {
      throw new Error(`El guion no respondió lo esperado (código ${r.status}). Revisa que la dirección termine en /exec y que, al implementarlo, hayas elegido «Cualquier usuario» en quién tiene acceso.`);
    }
    if (!datos.ok) {
      throw new Error(MENSAJES[datos.error]
        || (datos.error === 'fallo' ? `El guion falló al guardar: ${datos.detalle || 'sin detalle'}.` : `El guion no aceptó el envío (${datos.error}). Puede que su versión sea anterior a la de la app.`));
    }
    return datos;
  }

  /** Prueba la dirección y la clave contra el guion y, si responden, las deja guardadas. */
  async configurar(url, clave) {
    url = String(url || '').trim();
    clave = String(clave || '');
    if (!this.direccionValida(url)) throw new Error('Esa no parece la dirección de un guion de Google: empieza con https://script.google.com/ y termina en /exec.');
    if (clave.length < 12) throw new Error('La clave tiene 12 caracteres o más: es la misma que escribiste en el guion.');
    const r = await this._llamar({ url, clave }, { accion: 'probar' });
    this.config = { url, clave, carpetaUrl: soloHttps(r.carpetaUrl), libroUrl: soloHttps(r.libroUrl), subido: {}, filasPendientes: false, ultima: null, crudo: true, crudoHasta: 0, crudoBytes: 0 };
    await this.almacen.poner('nube', this.config);
    this._alDia();
    this._cambiar({});
  }

  /** Deja de subir. Lo que ya está en Drive se queda ahí. */
  async quitar() {
    this.config = null;
    await this.almacen.poner('nube', null);
    this._alDia();
    this._cambiar({});
  }

  /** Días con datos que no se han subido o que cambiaron desde su última subida. */
  async _pendientes() {
    const t = await this.almacen.totales();
    if (!t.primera) return [];
    const hoy = inicioDelDia(this.ahora());
    const recientes = otroDia(hoy, -DIAS_RECIENTES);
    const lista = [];
    for (let d = inicioDelDia(t.primera); d <= hoy; d = otroDia(d, 1)) {
      const fecha = fechaLocal(d);
      const previa = this.config.subido[fecha];
      if (previa && d < recientes) continue;
      const f = await this.almacen.firma(d, otroDia(d, 1));
      if (!f.seg) continue;
      const firma = `${f.seg}-${f.his}`;
      if (firma !== previa) lista.push({ d, fecha, firma });
    }
    return lista;
  }

  /** Sube lo pendiente. Devuelve true si quedó al día. Si ya hay una subida en curso, espera esa. */
  subir() {
    if (!this.config) return Promise.resolve(false);
    if (!this.enCurso) this.enCurso = this._subir().finally(() => { this.enCurso = null; });
    return this.enCurso;
  }

  async _subir() {
    const config = this.config;
    this._cambiar({ fase: 'subiendo', detalle: null, hechos: 0, total: 0, parte: 'dias' });
    try {
      const pendientes = await this._pendientes();
      this._cambiar({ total: pendientes.length });
      // Si cambiaron las fórmulas del resumen, lo ya subido a la hoja quedó calculado a la antigua.
      if (this.calculo != null && config.calculo !== this.calculo && Object.keys(config.subido).length) config.filasPendientes = true;
      for (const p of pendientes) {
        const contenido = await this.almacen.csv('segundos', p.d, otroDia(p.d, 1));
        await this._llamar(config, { accion: 'archivo', subcarpeta: 'segundos', nombre: `${p.fecha}.csv`, contenido });
        if (this.config !== config) return false;                    // la quitaron a media subida
        config.subido[p.fecha] = p.firma;
        config.filasPendientes = true;
        await this.almacen.poner('nube', config);
        this._cambiar({ hechos: this.e.hechos + 1, dias: Object.keys(config.subido).length });
      }
      if (config.filasPendientes && this.resumir) {
        // El resumen de un día depende de las noches anteriores, así que se mandan también los días recientes.
        const hoy = inicioDelDia(this.ahora());
        const dias = new Set(pendientes.map((p) => p.d));
        for (let d = hoy, k = 0; k < DIAS_RECIENTES; d = otroDia(d, -1), k++) if (config.subido[fechaLocal(d)]) dias.add(d);
        const { hoja, encabezados, filas } = await this.resumir([...dias].sort((a, b) => a - b));
        if (filas.length) await this._llamar(config, { accion: 'filas', hoja, encabezados, filas });
        if (this.config !== config) return false;
      }
      config.filasPendientes = false;
      if (this.calculo != null) config.calculo = this.calculo;
      await this.almacen.poner('nube', config);

      // Los registros completos, tal como llegaron de la pulsera: cada tramo se sube una sola
      // vez, en archivos nuevos (nunca se reemplaza uno ya subido).
      if (config.crudo !== false) {
        this._cambiar({ parte: 'crudo' });
        for (;;) {
          const tramos = await this.almacen.crudoDespuesDe(config.crudoHasta || 0, BYTES_POR_ARCHIVO);
          if (!tramos.length) break;
          const bytes = new Uint8Array(tramos.reduce((n, t) => n + t.bytes.byteLength, 0));
          tramos.reduce((p, t) => { bytes.set(new Uint8Array(t.bytes), p); return p + t.bytes.byteLength; }, 0);
          await this._llamar(config, { accion: 'archivo', subcarpeta: 'crudo', nombre: nombreDeCrudo(tramos[0]), contenido: aBase64(bytes) });
          if (this.config !== config) return false;
          config.crudoHasta = tramos[tramos.length - 1].n;
          config.crudoBytes = (config.crudoBytes || 0) + bytes.length;
          await this.almacen.poner('nube', config);
          this._cambiar({ crudoBytes: config.crudoBytes });
        }
      }

      config.ultima = this.ahora();
      await this.almacen.poner('nube', config);
      this._cambiar({ fase: 'al-dia', ultima: config.ultima, dias: Object.keys(config.subido).length, parte: null });
      return true;
    } catch (e) {
      if (this.config === config) this._cambiar({ fase: 'error', detalle: e && e.message ? e.message : String(e), parte: null });
      return false;
    }
  }
}
