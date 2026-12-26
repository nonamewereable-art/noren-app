# App móvil (web)

App web sin dependencias ni paso de compilación: HTML, CSS y JavaScript en módulos. Muestra
sueño, recuperación, carga, pulso y HRV de la pulsera.

Puede sacar los datos de dos lugares, y elige sola al abrir:

- **Directo:** la app habla con la pulsera por Bluetooth y guarda todo en el mismo aparato.
  No hace falta computadora. Es lo que usa cuando no encuentra un puente.
- **Puente:** la computadora lee la pulsera ([puente BLE](../puente-ble)) y la app le
  pregunta. Es lo que usa cuando la página la sirve el puente.

Con puente a la vista, la pestaña Pulsera deja cambiar de uno a otro.

## Dónde funciona el modo directo

Necesita Web Bluetooth y una página servida por HTTPS (o `localhost`).

| Aparato | Con qué | Estado |
|---|---|---|
| Computadora (Windows, Mac) | Chrome o Edge | Probado en Windows con una WHOOP 5.0 real |
| Android | Chrome | Sin probar |
| iPhone | App **Bluefy** (gratis), no Safari | Sin probar en un iPhone |

Safari no tiene Web Bluetooth, así que en iPhone la app no puede instalarse en la pantalla de
inicio y leer la pulsera a la vez: se abre dentro de Bluefy. Bluefy pide HTTPS, no ofrece
trabajo sin conexión (cada vez que se abre, la app se descarga de internet; los datos se
quedan en el teléfono) y solo funciona con la app en pantalla. Detalle y fuentes en
[whoop-5-protocolo.md](../../docs/investigacion/whoop-5-protocolo.md), sección 8.

La pulsera acepta un solo emparejamiento a la vez: al emparejarla con el teléfono deja de
entregarle historial a la computadora, y al revés.

## Pantallas

- **Resumen:** tres anillos (sueño, recuperación, carga), HRV de la noche, pulso en reposo,
  temperatura de piel, pasos, la noche en una tira y los minutos por zona de pulso.
- **Ahora:** pulso en vivo, HRV (RMSSD) de los últimos 2 minutos, último intervalo entre
  latidos y dos gráficas.
- **Día:** mínimo, promedio y máximo; tiempo registrado; pulso del día; RMSSD por tramos de
  5 minutos; descarga en CSV.
- **Pulsera:** conectar, desconectar, estado del historial, totales guardados, ajustes
  (pulso máximo y horas de sueño), copia en Google Drive y, en pruebas, alarma, temporizador
  y prueba de vibración.

Sueño, recuperación y carga son **estimaciones propias**, no las de WHOOP. Cómo se calculan
está al inicio de `js/resumen.js` y en la propia app («Cómo se calcula»). El sueño sale de la
marca de la propia pulsera (despierto, quieto, dormido, despierto en la noche; sección 10 de
`docs/investigacion/whoop-5-protocolo.md`). Con la primera noche real (26 dic 2026) se corrigió
un error: un rato largo «despierto en la noche» partía la noche en dos y la app mostraba
menos de la mitad de lo dormido. Falta validarlas con más noches y contra otra referencia;
los pasos tampoco se han comparado.

## Archivos

| Archivo | Qué hace |
|---|---|
| `index.html`, `estilos.css` | Estructura y estilo (colores del manual de marca, claro y oscuro) |
| `js/app.js` | Las cuatro pantallas, elegir la fuente y el arranque |
| `js/directo.js` | Fuente directa: conexión por Web Bluetooth, pulso en vivo, reconexión |
| `js/historial.js` | Bajada del historial de la pulsera (guardar antes de confirmar) |
| `js/whoop5.js` | Protocolo de la WHOOP 5.0: tramas, comandos de solo lectura, registros |
| `js/almacen.js`, `js/bloques.js` | Datos en el aparato (IndexedDB): un bloque por hora y su resumen por minuto |
| `js/resumen.js` | Sueño, recuperación y carga |
| `js/puente.js` | Fuente puente: habla con la computadora por HTTP y WebSocket |
| `js/metricas.js` | Limpieza de intervalos RR y cálculo de RMSSD, SDNN y pNN50 |
| `js/grafica.js` | Gráfica de línea en SVG con mira, globo y tabla de datos |
| `js/simulada.js` | Pulsera simulada con datos inventados, para pruebas y demostración |
| `js/nube.js` | Copia en Google Drive: qué días faltan por subir y el envío al guion |
| `nube/guion-drive.gs` | El guion de Google (Apps Script) que cada quien instala en su cuenta y guarda en su Drive |
| `nube/guia.html` | Guía paso a paso para instalar el guion |
| `js/version.js`, `version.json` | Qué versión está corriendo y cuál es la publicada («Buscar actualización») |
| `publicar.ps1` | Prepara una publicación: copia al clon público, sella la versión y busca datos privados |

## Cómo guarda los datos el modo directo

- Cada tramo que manda la pulsera se guarda tal cual **antes** de confirmárselo, porque al
  confirmarlo la pulsera lo borra de su memoria. Si la app se cierra a media bajada, al
  abrirla se rehace con lo crudo.
- Lo crudo se conserva 14 días (unos 11 MB por día). Lo decodificado ocupa cerca de 1.4 MB
  por día y no se borra.
- Son datos de salud: no salen del aparato, salvo la copia a Drive si su dueño la activa.
  Para llevárselos a mano, la pestaña Día exporta CSV.

## Alarma y temporizador (modo directo, en pruebas)

La pulsera guarda alarmas por su cuenta y vibra sola a esa hora, con o sin teléfono cerca,
una sola vez; se apaga con doble golpe. La app solo le manda la hora:

- **Alarma:** la próxima vez que den esa hora, en la casilla 1 de la pulsera.
- **Temporizador:** otra alarma, a «ahora más N minutos», en la casilla 2.
- **Probar vibración:** dos pulsos, para saber si la pulsera acepta la orden.
- **Fuerza de la vibración:** 100, 80, 60, 40 o 20 %. Son cinco efectos de la biblioteca del
  chip del motor; el de 100 % es el de fábrica y los demás no están documentados en una WHOOP.
  Vale para la prueba y para lo que se ponga después de elegirla.

Son las únicas órdenes que cambian algo en la pulsera (`vibrar`, `ponerAlarma`, `leerAlarma`
y `quitarAlarma` en `js/whoop5.js`; lo demás del protocolo sigue siendo de solo lectura). La
app muestra lo que la pulsera contestó y nunca da nada por hecho. Están probadas contra la
pulsera simulada y contra tramas capturadas de la app oficial, pero **no en una pulsera real
con firmware 50.44.x**: la investigación está en la sección 9 del documento del protocolo.
No se mandan a media bajada del historial.

## Copia en Google Drive (modo directo)

Opcional. La app no tiene servidor ni inicia sesión en Google (dentro de Bluefy no se
puede), así que la copia pasa por un guion de Apps Script que el dueño de los datos instala
una vez en su propia cuenta (`nube/guia.html`). El guion crea en su Drive:

- `NOREN datos/segundos/AAAA-MM-DD.csv`: un archivo por día, un renglón por segundo (pulso,
  intervalos RR, temperatura, pasos, actividad, estado, movimiento). Cerca de 4 MB por día.
- `NOREN resumen diario`: hoja de cálculo con un renglón por día (lo de la pantalla Resumen).
- `NOREN datos/crudo/AAAA-MM-DD_HHMMSS_nNNNNNNN.bin`: los registros completos, tal como los
  manda la pulsera (tramas del protocolo, una tras otra, con los campos que la app todavía
  no decodifica). Unos 11 MB por día, en archivos de hasta 4 MB; cada tramo se sube una sola
  vez y nunca se reemplaza. Se puede apagar con la casilla de la tarjeta.

Cómo funciona:

- Después de cada bajada (o con «Subir ahora»), `js/nube.js` compara cuántos segundos hay
  guardados de cada día con lo que subió la última vez y manda solo los días que cambiaron.
  El archivo de un día se reemplaza completo.
- La dirección del guion y la clave se guardan solo en el aparato y viajan en el cuerpo del
  envío. La clave está escrita en la copia del guion de cada persona, no en este código.
- El guion solo escribe en su carpeta y su hoja; nunca devuelve contenido del Drive.
- Si el navegador no logra leer la respuesta del guion, la app prueba si al menos llega a él:
  así distingue «sin internet» de «el guion pide iniciar sesión», que es lo que pasa cuando
  al implementarlo no quedó «Cualquier usuario» en quién tiene acceso.
- Si se cambia el guion hay que implementarlo como versión nueva (la guía dice cómo).

## Probar en la computadora

```powershell
software\puente-ble\.venv\Scripts\python.exe software\app-movil\pruebas\servir.py
```

- `http://localhost:8770/?demo=1`: la app completa con la pulsera simulada (cinco días
  inventados). Usa una base aparte, `noren-demo`.
- `http://localhost:8770/pruebas/prueba-directo.html`: 39 comprobaciones de la conexión
  directa (bajada completa, caída a media bajada, cierre de la app, historial retenido,
  vibración, alarma y temporizador).
- `http://localhost:8770/`: modo directo de verdad. Con `?mirar=1` recibe el primer tramo
  del historial y **no** lo confirma, así la pulsera lo conserva.

Pruebas que no necesitan navegador:

```powershell
node software\app-movil\pruebas\probar-whoop5.mjs
```

```powershell
node software\app-movil\pruebas\probar-bloques.mjs
```

```powershell
node software\app-movil\pruebas\probar-resumen.mjs
```

```powershell
node software\app-movil\pruebas\probar-version.mjs
```

```powershell
node software\app-movil\pruebas\probar-guion.mjs
```

Esa última corre el guion real de Drive contra un Google simulado (13 pruebas). La subida
desde la app se prueba en el navegador con ese mismo guion servido en esta computadora:

```powershell
node software\app-movil\pruebas\guion-simulado.mjs
```

y luego `http://localhost:8770/pruebas/prueba-nube.html` (45 comprobaciones). Con el guion
simulado encendido, la tarjeta «Copia en Google Drive» de `http://localhost:8770/?demo=1`
acepta su dirección (`http://localhost:8772/macros/s/prueba/exec`) y su clave de prueba.

Prueba con una pulsera real, sin gastar su historial (los pasos están al inicio del archivo;
el panel del navegador de la app de escritorio no sirve para esto porque cancela la lista de
aparatos Bluetooth):

```powershell
node software\app-movil\pruebas\probar-real.mjs "<nombre exacto de tu pulsera>"
```

Resultado del 2026-12-25 con Chrome 159 en Windows y una WHOOP 5.0 (firmware 50.44.1.0) ya
emparejada con la computadora: conectó en 4 s, leyó batería, modelo y versiones, llegó pulso
en vivo con intervalos y un tramo de 30 registros del historial, que quedó guardado y sin
confirmar; el puente bajó después ese mismo tramo, así que la pulsera lo conservó. La app
también se probó servida desde una subcarpeta, como queda en un sitio publicado.

## Publicación

La app está publicada con GitHub Pages desde un repositorio aparte, público y solo con esta
carpeta: <https://nonamewereable-art.github.io/noren-app/> (repositorio `noren-app`). No lleva
datos, puente ni configuración. Con `?demo=1` al final abre la demostración.

Para volver a publicar después de un cambio, con el clon en `%USERPROFILE%\proyectos\noren-app`:

```powershell
powershell -File software\app-movil\publicar.ps1
```

El script copia esta carpeta al clon, le pone a cada archivo un sello de versión (fecha y
hora) en su dirección, escribe `version.json` y busca datos privados. No sube nada: después,
dentro del clon, `git commit` y `git push`. GitHub tarda cerca de un minuto en actualizar.

**Por qué el sello.** El navegador guarda copias de los archivos unos minutos (o más). Sin
sello, tras publicar podía quedarse con unos módulos nuevos y otros viejos, y la app salía a
medias (por ejemplo, sin la tarjeta de alarma). Con el sello, `index.html` pide
`js/app.js?v=SELLO` y cada módulo importa a los demás con el mismo sello: una versión nueva
son direcciones nuevas. En esta carpeta los archivos van sin sello; solo se sellan al publicar.

**Buscar actualización.** Al abrir, y con el botón de la pestaña Pulsera, la app pide
`version.json` (siempre sin copia) y lo compara con el sello con que se cargó. Si hay una
versión nueva lo avisa arriba y «Actualizar» vuelve a pedir la página con `?v=SELLO`, que al
ser una dirección nueva se baja de internet. Lo guardado en el aparato no se toca.

## Pendiente

- Probarla en el iPhone con Bluefy: emparejamiento, bajada completa y si conserva lo guardado.
- La vibración ya se probó en la pulsera real (firmware 50.44.1.0, 2026-12-25): vibra. Falta
  saber si los niveles más suaves se sienten distintos, si la alarma suena sin el teléfono
  cerca y si el doble golpe la apaga.
- Alarma que se repite cada día (la pulsera la borra al sonar; habría que volver a guardarla).
- Validar sueño, recuperación, carga y pasos con noches reales.
- Copia a Drive: el 2026-12-25 subió desde Bluefy a un guion de verdad el archivo del día y
  el renglón del resumen. Falta confirmar la subida de los registros completos (`crudo/`).
- Volver a cargar en la app lo que está en Drive, por si se pierde lo guardado en el teléfono.
- App nativa para iPhone si hace falta sincronizar en segundo plano (ver sección 8 del
  documento del protocolo).
