// Gráfica de línea en SVG, sin dependencias. Una sola serie por gráfica.
//
//   const g = crearGrafica(elemento, { nombre: 'Pulso', unidad: 'lpm', ... });
//   g.pintar({ x: [ms...], y: [valor|null...], min: [...], max: [...] });
//
// Trae: rejilla discreta, marcas limpias, mira vertical con globo (ratón, dedo y teclado)
// y una tabla con los mismos datos para quien no pueda o no quiera leer la gráfica.

const SVG = 'http://www.w3.org/2000/svg';
const PASOS_Y = [1, 2, 5, 10];
const PASOS_X = [10e3, 30e3, 60e3, 120e3, 300e3, 600e3, 900e3, 1800e3, 3600e3, 7200e3, 10800e3, 21600e3];

function nodo(nombre, atributos = {}, padre = null) {
  const n = document.createElementNS(SVG, nombre);
  for (const [k, v] of Object.entries(atributos)) n.setAttribute(k, v);
  if (padre) padre.appendChild(n);
  return n;
}

export function hora(ms, conSegundos = false) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}${conSegundos ? ':' + p(d.getSeconds()) : ''}`;
}

function escalaY(min, max, rangoMinimo) {
  if (max - min < rangoMinimo) {
    const centro = (max + min) / 2;
    min = centro - rangoMinimo / 2; max = centro + rangoMinimo / 2;
  }
  const holgura = (max - min) * 0.06;
  min -= holgura; max += holgura;
  const bruto = (max - min) / 3;
  const magnitud = 10 ** Math.floor(Math.log10(bruto));
  const paso = (PASOS_Y.find((p) => p * magnitud >= bruto) || 10) * magnitud;
  const y0 = Math.floor(min / paso) * paso;
  const y1 = Math.ceil(max / paso) * paso;
  const marcas = [];
  for (let v = y0; v <= y1 + paso / 2; v += paso) marcas.push(Math.round(v * 1000) / 1000);
  return { y0, y1, marcas };
}

function marcasDeTiempo(x0, x1, anchoPx) {
  const cuantas = Math.max(2, Math.floor(anchoPx / 78));
  const paso = PASOS_X.find((p) => (x1 - x0) / p <= cuantas) || PASOS_X[PASOS_X.length - 1];
  const desfase = -new Date(x0).getTimezoneOffset() * 60000;      // alinear a la hora local
  const marcas = [];
  for (let v = Math.ceil((x0 + desfase) / paso) * paso - desfase; v <= x1; v += paso) {
    marcas.push({ x: v, texto: hora(v, paso < 60e3) });
  }
  return marcas;
}

export function crearGrafica(contenedor, opciones = {}) {
  const o = {
    alto: 180, nombre: 'Valor', unidad: '', rangoMinimo: 10, huecoMs: 5000,
    franja: false, puntos: false, puntoFinal: false, segundos: false,
    decimales: 0, dominioX: null, vacio: 'Aún no hay datos.', tabla: null, ...opciones,
  };
  const margen = { izq: 34, der: 10, arr: 10, aba: 22 };
  let datos = { x: [], y: [] };
  let escala = null;         // funciones px del último dibujo
  let elegido = -1;          // índice bajo la mira
  let ocultar = 0;

  contenedor.textContent = '';
  contenedor.tabIndex = 0;
  contenedor.setAttribute('role', 'group');
  contenedor.setAttribute('aria-label', `Gráfica: ${o.nombre}. Usa las flechas para recorrer los valores.`);

  const svg = nodo('svg', { role: 'img', 'aria-hidden': 'true' });
  const globo = document.createElement('div');
  globo.className = 'g-globo'; globo.hidden = true;
  const vacio = document.createElement('div');
  vacio.className = 'g-vacio'; vacio.textContent = o.vacio; vacio.hidden = true;
  const detalles = document.createElement('details');
  detalles.className = 'g-tabla';
  const resumen = document.createElement('summary');
  resumen.textContent = 'Ver los datos en tabla';
  const rodar = document.createElement('div');
  rodar.className = 'rodar';
  detalles.append(resumen, rodar);
  contenedor.append(svg, globo, vacio, detalles);

  const formato = (v) => v == null ? '—' : v.toLocaleString('es-MX', { maximumFractionDigits: o.decimales, minimumFractionDigits: o.decimales });

  function indicesValidos() {
    const idx = [];
    for (let i = 0; i < datos.x.length; i++) if (datos.y[i] != null && Number.isFinite(datos.y[i])) idx.push(i);
    return idx;
  }

  function dibujar() {
    const ancho = Math.max(220, Math.round(contenedor.clientWidth || 320));
    const alto = o.alto;
    const idx = indicesValidos();
    svg.textContent = '';
    if (!idx.length) {
      svg.style.display = 'none'; detalles.hidden = true; vacio.hidden = false; globo.hidden = true; escala = null;
      return;
    }
    svg.style.display = ''; detalles.hidden = !o.tabla; vacio.hidden = true;
    svg.setAttribute('viewBox', `0 0 ${ancho} ${alto}`);
    svg.setAttribute('width', ancho); svg.setAttribute('height', alto);

    // Dominios
    let [x0, x1] = (o.dominioX && o.dominioX(datos)) || [datos.x[idx[0]], datos.x[idx[idx.length - 1]]];
    if (x1 <= x0) x1 = x0 + 1000;
    let yMin = Infinity, yMax = -Infinity;
    for (const i of idx) {
      const a = o.franja && datos.min ? datos.min[i] : datos.y[i];
      const b = o.franja && datos.max ? datos.max[i] : datos.y[i];
      if (a < yMin) yMin = a; if (b > yMax) yMax = b;
    }
    const ey = escalaY(yMin, yMax, o.rangoMinimo);
    const izq = margen.izq, der = ancho - margen.der, arr = margen.arr, aba = alto - margen.aba;
    const px = (x) => izq + ((x - x0) / (x1 - x0)) * (der - izq);
    const py = (y) => aba - ((y - ey.y0) / (ey.y1 - ey.y0)) * (aba - arr);
    escala = { px, py, izq, der, arr, aba, x0, x1, idx, ancho };

    // Rejilla y marcas
    for (const v of ey.marcas) {
      const y = Math.round(py(v)) + 0.5;
      nodo('line', { class: v === ey.marcas[0] ? 'g-base' : 'g-rejilla', x1: izq, x2: der, y1: y, y2: y }, svg);
      const t = nodo('text', { class: 'g-marca', x: izq - 6, y: y + 3.5, 'text-anchor': 'end' }, svg);
      t.textContent = formato(v);
    }
    for (const m of marcasDeTiempo(x0, x1, der - izq)) {
      const x = px(m.x);
      if (x < izq - 1 || x > der + 1) continue;
      const ancla = x < izq + 16 ? 'start' : x > der - 16 ? 'end' : 'middle';
      const t = nodo('text', { class: 'g-marca', x, y: alto - 6, 'text-anchor': ancla }, svg);
      t.textContent = m.texto;
    }

    // Tramos continuos (se corta la línea donde faltan datos)
    const tramos = [];
    let actual = [];
    for (let k = 0; k < idx.length; k++) {
      const i = idx[k];
      if (actual.length && datos.x[i] - datos.x[actual[actual.length - 1]] > o.huecoMs) { tramos.push(actual); actual = []; }
      actual.push(i);
    }
    if (actual.length) tramos.push(actual);

    if (o.franja && datos.min && datos.max) {
      for (const tr of tramos) {
        if (tr.length < 2) continue;
        let d = '';
        tr.forEach((i, k) => { d += `${k ? 'L' : 'M'}${px(datos.x[i]).toFixed(1)} ${py(datos.max[i]).toFixed(1)}`; });
        for (let k = tr.length - 1; k >= 0; k--) d += `L${px(datos.x[tr[k]]).toFixed(1)} ${py(datos.min[tr[k]]).toFixed(1)}`;
        nodo('path', { class: 'g-franja', d: d + 'Z' }, svg);
      }
    }
    for (const tr of tramos) {
      if (tr.length === 1) {
        if (!o.puntos) nodo('circle', { class: 'g-punto-chico', cx: px(datos.x[tr[0]]), cy: py(datos.y[tr[0]]), r: 1.5 }, svg);
        continue;
      }
      let d = '';
      tr.forEach((i, k) => { d += `${k ? 'L' : 'M'}${px(datos.x[i]).toFixed(1)} ${py(datos.y[i]).toFixed(1)}`; });
      nodo('path', { class: 'g-linea', d }, svg);
    }
    if (o.puntos) {
      for (const i of idx) nodo('circle', { class: 'g-punto', cx: px(datos.x[i]), cy: py(datos.y[i]), r: 4 }, svg);
    } else if (o.puntoFinal) {
      const i = idx[idx.length - 1];
      nodo('circle', { class: 'g-punto', cx: px(datos.x[i]), cy: py(datos.y[i]), r: 4.5 }, svg);
    }

    // Mira
    const mira = nodo('g', { 'data-mira': '', style: 'display:none' }, svg);
    nodo('line', { class: 'g-mira', y1: arr, y2: aba }, mira);
    nodo('circle', { class: 'g-punto', r: 5 }, mira);
    nodo('rect', { class: 'g-zona', x: izq - 8, y: 0, width: der - izq + 16, height: alto }, svg);

    if (elegido >= 0) mostrar(Math.min(elegido, datos.x.length - 1), false);
    if (detalles.open) llenarTabla();
  }

  function mostrar(i, moverGlobo = true) {
    if (!escala || i < 0 || datos.y[i] == null) return esconder();
    elegido = i;
    const x = escala.px(datos.x[i]), y = escala.py(datos.y[i]);
    const mira = svg.querySelector('[data-mira]');
    if (!mira) return;
    mira.style.display = '';
    const linea = mira.firstChild, punto = mira.lastChild;
    linea.setAttribute('x1', Math.round(x) + 0.5); linea.setAttribute('x2', Math.round(x) + 0.5);
    punto.setAttribute('cx', x); punto.setAttribute('cy', y);

    globo.textContent = '';
    const valor = document.createElement('strong');
    valor.textContent = `${formato(datos.y[i])} ${o.unidad}`.trim();
    globo.append(valor);
    if (o.franja && datos.min && datos.max) {
      const rango = document.createElement('div');
      rango.textContent = `de ${formato(datos.min[i])} a ${formato(datos.max[i])}`;
      globo.append(rango);
    }
    const cuando = document.createElement('div');
    cuando.textContent = o.etiquetaX ? o.etiquetaX(datos, i) : hora(datos.x[i], o.segundos);
    globo.append(cuando);
    globo.hidden = false;
    const gw = globo.offsetWidth, gh = globo.offsetHeight;
    const factor = svg.getBoundingClientRect().width / escala.ancho || 1;
    let gx = x * factor - gw / 2;
    gx = Math.max(0, Math.min(gx, contenedor.clientWidth - gw));
    let gy = y * factor - gh - 12;
    if (gy < -6) gy = y * factor + 14;
    globo.style.transform = `translate(${Math.round(gx)}px, ${Math.round(gy)}px)`;
  }

  function esconder() {
    elegido = -1;
    globo.hidden = true;
    const mira = svg.querySelector('[data-mira]');
    if (mira) mira.style.display = 'none';
  }

  function masCercano(clienteX) {
    if (!escala) return -1;
    const caja = svg.getBoundingClientRect();
    const x = ((clienteX - caja.left) / caja.width) * escala.ancho;
    let mejor = -1, distancia = Infinity;
    for (const i of escala.idx) {
      const d = Math.abs(escala.px(datos.x[i]) - x);
      if (d < distancia) { distancia = d; mejor = i; }
    }
    return mejor;
  }

  svg.addEventListener('pointermove', (e) => { clearTimeout(ocultar); mostrar(masCercano(e.clientX)); });
  svg.addEventListener('pointerdown', (e) => { clearTimeout(ocultar); mostrar(masCercano(e.clientX)); });
  svg.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') esconder(); });
  svg.addEventListener('pointerup', (e) => { if (e.pointerType !== 'mouse') { clearTimeout(ocultar); ocultar = setTimeout(esconder, 3000); } });
  svg.addEventListener('pointercancel', esconder);

  contenedor.addEventListener('keydown', (e) => {
    if (!escala) return;
    const idx = escala.idx;
    let k = idx.indexOf(elegido);
    if (e.key === 'ArrowLeft') k = k < 0 ? idx.length - 1 : Math.max(0, k - 1);
    else if (e.key === 'ArrowRight') k = k < 0 ? idx.length - 1 : Math.min(idx.length - 1, k + 1);
    else if (e.key === 'Home') k = 0;
    else if (e.key === 'End') k = idx.length - 1;
    else if (e.key === 'Escape') { esconder(); return; }
    else return;
    e.preventDefault();
    mostrar(idx[k]);
  });
  contenedor.addEventListener('blur', esconder);

  function llenarTabla() {
    if (!o.tabla) return;
    const { columnas, filas } = o.tabla(datos);
    const tabla = document.createElement('table');
    const cabeza = tabla.createTHead().insertRow();
    for (const c of columnas) { const th = document.createElement('th'); th.scope = 'col'; th.textContent = c; cabeza.append(th); }
    const cuerpo = tabla.createTBody();
    for (const fila of filas) {
      const tr = cuerpo.insertRow();
      for (const celda of fila) tr.insertCell().textContent = celda;
    }
    rodar.textContent = '';
    rodar.append(tabla);
  }
  detalles.addEventListener('toggle', () => { if (detalles.open) llenarTabla(); });

  let anchoPrevio = 0;
  const observador = new ResizeObserver(() => {
    const ancho = Math.round(contenedor.clientWidth);
    if (ancho && ancho !== anchoPrevio) { anchoPrevio = ancho; dibujar(); }
  });
  observador.observe(contenedor);

  return {
    pintar(nuevos) { datos = nuevos; dibujar(); },
    vaciar(texto) { if (texto) vacio.textContent = texto; datos = { x: [], y: [] }; dibujar(); },
    destruir() { observador.disconnect(); contenedor.textContent = ''; },
  };
}
