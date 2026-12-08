"""Private Unix-socket HTTP telemetry endpoint."""
import fcntl
from http.server import BaseHTTPRequestHandler
import json
import os
from socketserver import UnixStreamServer
import socket
import stat
from threading import Thread


def serve(path, snapshot, manual_drive=None):
    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path != '/state':
                self.send_error(404)
                return
            body = json.dumps(snapshot(), allow_nan=False).encode()
            self.send_response(200)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *_):
            pass

        def do_POST(self):
            if self.path != '/manual-drive' or manual_drive is None:
                self.send_error(404)
                return
            try:
                size = int(self.headers.get('Content-Length', 0))
                if not 3 <= size <= 9:
                    raise ValueError()
                left, right = map(int, self.rfile.read(size).split())
                if max(abs(left), abs(right)) > 150:
                    raise ValueError()
            except ValueError:
                self.send_error(400)
                return
            self.send_response(204 if manual_drive(left, right) else 409)
            self.end_headers()

    lock = open(path + '.lock', 'a', encoding='utf-8')

    class Server(UnixStreamServer):
        def get_request(self):
            connection, address = super().get_request()
            connection.settimeout(.2)
            return connection, address

        def server_close(self):
            try:
                super().server_close()
            finally:
                lock.close()

    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        try:
            status = os.lstat(path)
        except FileNotFoundError:
            status = None
        if status is not None:
            if not stat.S_ISSOCK(status.st_mode) or status.st_uid != os.getuid():
                raise RuntimeError(f'Refusing to replace {path}')
            with socket.socket(socket.AF_UNIX) as probe:
                probe.settimeout(.5)
                try:
                    probe.connect(path)
                except ConnectionRefusedError:
                    os.unlink(path)
                else:
                    raise RuntimeError(f'Socket already in use: {path}')
        server = Server(path, Handler)
        os.chmod(path, 0o660)
    except BaseException:
        lock.close()
        raise
    Thread(target=server.serve_forever, daemon=True).start()
    return server
