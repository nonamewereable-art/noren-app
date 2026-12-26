// Fuente de datos «puente»: la computadora lee la pulsera y esta app le pregunta por HTTP
// y escucha las lecturas al momento por WebSocket. Mismo origen que la página.
//
// Otra fuente (por ejemplo, Bluetooth directo desde el navegador) puede ofrecer estos
// mismos métodos y eventos y la app no cambia.

import { variabilidadPorTramos } from './metricas.js?v=20261225-2113';

export class FaltaPin extends Error {}

export class Puente extends EventTarget {
  constructor(base = '') {
    super();
    this.modo = 'puente';
    this.base = base;
    this.enchufe = null;
    this.abierto = false;
    this.espera = 1000;
    this.cerrado = false;
    this.reloj = 0;
  }

  async pedir(ruta, opciones = {}) {
    const r = await fetch(this.base + ruta, { credentials: 'same-origin', cache: 'no-store', ...opciones });
    if (r.status === 401) throw new FaltaPin();
    if (!r.ok) throw new Error(`El puente respondió ${r.status}`);
    return r.json();
  }

  async entrar(pin) {
    const r = await fetch(this.base + '/api/entrar', {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin }),
    });
    if (r.status === 429) return 'espera';
    return r.ok ? 'ok' : 'mal';
  }

  estado() { return this.pedir('/api/estado'); }
  recientes(segundos) { return this.pedir(`/api/recientes?segundos=${segundos}`); }
  pulso(desde, hasta, pasoSeg) { return this.pedir(`/api/pulso?desde=${desde}&hasta=${hasta}&paso=${pasoSeg}`); }
  rr(desde, hasta) { return this.pedir(`/api/rr?desde=${desde}&hasta=${hasta}`); }
  minutos(desde, hasta) { return this.pedir(`/api/minutos?desde=${desde}&hasta=${hasta}`); }
  /** HRV (RMSSD) por tramos de 5 minutos, calculado aquí con los intervalos que da el puente. */
  async hrv5(desde, hasta) {
    const r = await this.rr(desde, hasta);
    return variabilidadPorTramos(r.t, r.ms, desde, hasta, 300e3, 30);
  }
  dias() { return this.pedir(`/api/dias?tz=${-new Date().getTimezoneOffset()}`); }
  dispositivos() { return this.pedir('/api/dispositivos'); }
  elegir(nombre) {
    return this.pedir('/api/dispositivo', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ nombre }),
    });
  }
  rutaExportar(tipo, desde, hasta) { return `${this.base}/api/exportar?tipo=${tipo}&desde=${desde}&hasta=${hasta}`; }

  /** Abre el canal en vivo y lo vuelve a abrir solo si se cae. */
  escuchar() {
    this.cerrado = false;
    clearTimeout(this.reloj);
    if (this.enchufe && this.enchufe.readyState <= 1) return;
    const protocolo = location.protocol === 'https:' ? 'wss' : 'ws';
    const origen = this.base ? this.base.replace(/^http/, 'ws') : `${protocolo}://${location.host}`;
    const enchufe = new WebSocket(`${origen}/api/vivo`);
    this.enchufe = enchufe;
    enchufe.onopen = () => {
      this.abierto = true; this.espera = 1000;
      this.dispatchEvent(new CustomEvent('enlace', { detail: { abierto: true } }));
    };
    enchufe.onmessage = (m) => {
      let evento;
      try { evento = JSON.parse(m.data); } catch { return; }
      if (evento && typeof evento.tipo === 'string') this.dispatchEvent(new CustomEvent(evento.tipo, { detail: evento }));
    };
    enchufe.onclose = () => {
      if (this.enchufe !== enchufe) return;
      const estaba = this.abierto;
      this.abierto = false;
      if (estaba) this.dispatchEvent(new CustomEvent('enlace', { detail: { abierto: false } }));
      else this.dispatchEvent(new CustomEvent('sin-enlace'));
      if (!this.cerrado) {
        this.reloj = setTimeout(() => this.escuchar(), this.espera);
        this.espera = Math.min(this.espera * 1.6, 15000);
      }
    };
    enchufe.onerror = () => { try { enchufe.close(); } catch { /* ya estaba cerrado */ } };
  }

  detener() {
    this.cerrado = true;
    clearTimeout(this.reloj);
    if (this.enchufe) this.enchufe.close();
  }
}
