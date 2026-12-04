"""Check the read-only dashboard and measure its authenticated MJPEG feed."""
import argparse
import http.cookiejar
import json
from pathlib import Path
import time
import urllib.error
import urllib.request


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--url', default='http://127.0.0.1:8080')
    parser.add_argument('--config', type=Path, default=Path.home()/'.config/xplorer/web.env')
    parser.add_argument('--seconds', type=int, default=10, choices=range(3, 31), metavar='3-30')
    options = parser.parse_args()
    base = options.url.rstrip('/')
    token = next(line.partition('=')[2].strip() for line in options.config.read_text().splitlines()
                 if line.startswith('XPLORER_TOKEN='))
    session = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))

    def request(path, body=None):
        data = None if body is None else json.dumps(body).encode()
        headers = {} if body is None else {'Content-Type': 'application/json'}
        return session.open(urllib.request.Request(base+path, data, headers), timeout=12)

    try:
        with request('/api/state'):
            raise RuntimeError('API accepted an unauthenticated request')
    except urllib.error.HTTPError as error:
        if error.code != 401:
            raise

    with request('/api/login', {'token': token}) as response:
        if not json.load(response)['ok']:
            raise RuntimeError('Dashboard rejected the access token')
    with request('/api/state') as response:
        state = json.load(response)
        if state['simulated'] or state['mode'] != 'remote':
            raise RuntimeError('The hardware dashboard must be in Remote for this check')

    with request('/api/camera') as video:
        if video.headers.get_content_type() != 'multipart/x-mixed-replace':
            raise RuntimeError('Camera response must be multipart MJPEG')
        start = time.monotonic()
        frames = total = 0
        tail = b''
        while time.monotonic()-start < options.seconds:
            chunk = video.read1(65536)
            if not chunk:
                raise RuntimeError('Camera stream ended early')
            frames += (tail+chunk).count(b'\xff\xd8')
            total += len(chunk)
            tail = chunk[-1:]
        elapsed = time.monotonic()-start
        if frames == 0:
            raise RuntimeError('No JPEG frames arrived')
        print(f'{frames} frames in {elapsed:.1f} s ({frames/elapsed:.1f} fps, {total/elapsed/1024:.1f} KiB/s)')


if __name__ == '__main__':
    main()
