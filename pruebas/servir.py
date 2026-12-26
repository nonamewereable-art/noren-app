"""Sirve la app sola, sin puente ni Bluetooth, para desarrollarla y probarla en esta computadora.

    python software/app-movil/pruebas/servir.py [puerto]

Abre http://localhost:8770 (la app, que al no encontrar puente entra en modo directo),
http://localhost:8770/?demo=1 (con la pulsera simulada) o
http://localhost:8770/pruebas/prueba-directo.html (las pruebas de la conexión directa).

Solo escucha en esta computadora y pide al navegador no guardar copias, para que cada
cambio en el código se vea al recargar.
"""
import sys
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


class SinCopias(SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def log_message(self, *_):
        pass


if __name__ == "__main__":
    puerto = int(sys.argv[1]) if len(sys.argv) > 1 else 8770
    carpeta = Path(__file__).resolve().parent.parent
    servidor = ThreadingHTTPServer(("127.0.0.1", puerto), partial(SinCopias, directory=str(carpeta)))
    print(f"App en http://localhost:{puerto}  (Ctrl+C para cerrar)")
    try:
        servidor.serve_forever()
    except KeyboardInterrupt:
        pass
