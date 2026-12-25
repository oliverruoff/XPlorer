"""Loopback-only recorder. Raw recordings never leave this Mac."""
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
import json
import math
import os
import re
import secrets
import sys
import wave
import webbrowser
from array import array

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
DATA = ROOT / 'data/studio'
TAKES = DATA / 'aufnahmen'
TOKEN = secrets.token_urlsafe()
PROMPTS = """Huhu, ich bin Alf-E! Hast du kurz Zeit für ein kleines Abenteuer?
Psst, ich glaube, unter dem Sofa wohnt ein Staubmonster.
Oh, da bist du ja! Ich hab dich schon vermisst.
Kannst du mir verraten, wo die Küche ist?
Ich bin zwar klein, aber meine Räder sind ziemlich flink.
Hoppla! Da stand doch gestern noch kein Blumentopf.
Gute Nacht, schlaf schön und träum was Lustiges.
Mein Akku ist fast leer. Ich kuschle mich kurz in die Ladestation.
Stopp! Ich bleibe hier stehen.
Juhu, geschafft! Darf ich noch eine Runde drehen?
Das Wohnzimmer ist gleich um die Ecke.
Huch, hast du das auch gehört?
Ich lade gerade und mache es mir gemütlich.
Wie wär's mit einem kleinen Wettrennen bis zur Tür?
Ich fahre jetzt vorsichtig rückwärts und drehe mich um.
Bitte lass mir ein bisschen Platz zum Wenden.
Heute ist ein richtig schöner Tag zum Entdecken.
Eins, zwei, drei, und los geht's!
Ich bin mir noch nicht sicher, wo ich gerade bin.
Magst du mir das bitte noch einmal erklären?
Ein winziger Käfer krabbelt über den gelben Teppich.
Fünf flinke Frösche hüpfen durch die Pfützen.
Siehst du die weißen Wolken über den Dächern?
Zwischen dem Schrank und dem Tisch ist es ganz schön eng.
Mein Lieblingsgeräusch ist das Klicken der Kaffeemaschine.
Entschuldigung, hier komme ich leider nicht weiter.
Wenn du möchtest, warte ich einfach hier auf dich.
Na, wer von uns beiden hat heute die bessere Laune?
Ich habe noch siebenundachtzig Prozent Akku.
Bis gleich, ich bin schon auf dem Weg!""".splitlines()


def recordings():
    return {p.stem: round((p.stat().st_size-44)/44100, 2)
            for p in TAKES.glob('*.wav') if re.fullmatch(r'[0-9a-f]{16}', p.stem)}


def save(body):
    line = body['text'].strip()
    if not 3 <= len(line) <= 240 or any(c in line for c in '|\r\n'):
        raise ValueError('Bitte einen kurzen Satz als Transkript eingeben.')
    import base64
    pcm = array('h', base64.b64decode(body['audio'], validate=True))
    if not 22050 <= len(pcm) <= 22050*18:
        raise ValueError('Bitte zwischen einer und achtzehn Sekunden aufnehmen.')
    if max(map(abs, pcm)) < 900 or math.sqrt(sum(x*x for x in pcm)/len(pcm)) < 100:
        raise ValueError('Aufnahme zu leise. Bitte näher ans Mikrofon gehen.')
    if sum(abs(x) >= 32760 for x in pcm) > len(pcm)*.001:
        raise ValueError('Übersteuert. Bitte etwas weiter vom Mikrofon weggehen.')
    key = secrets.token_hex(8)
    with wave.open(str(TAKES / (key+'.wav')), 'wb') as out:
        out.setparams((1, 2, 22050, 0, 'NONE', ''))
        out.writeframes(pcm.tobytes())
    with (TAKES/'metadata.csv').open('a', encoding='utf8') as f:
        f.write(f'{key}.wav|{line}\n')


class Handler(BaseHTTPRequestHandler):
    def reply(self, body, mime='application/json', status=200):
        self.send_response(status)
        self.send_header('Content-Type', mime+'; charset=utf-8')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Frame-Options', 'DENY')
        self.end_headers()
        self.wfile.write(body.encode())

    def do_GET(self):
        if self.headers.get('Host') != self.server.address or self.path != '/':
            return self.send_error(404)
        html = (HERE/'index.html').read_text()
        self.reply(html.replace('TOKEN_HERE', TOKEN).replace('PROMPTS_HERE', json.dumps(PROMPTS)), 'text/html')

    def do_POST(self):
        size = int(self.headers.get('Content-Length', 0))
        if (self.headers.get('Host') != self.server.address or self.headers.get('X-Studio') != TOKEN
                or self.path not in ('/save', '/status') or not 0 <= size <= 1200000):
            return self.send_error(403)
        try:
            if self.path == '/save':
                save(json.loads(self.rfile.read(size)))
            items = recordings()
            self.reply(json.dumps(dict(count=len(items), seconds=sum(items.values()))))
        except (ValueError, KeyError, OSError) as exc:
            self.reply(json.dumps(str(exc)), status=400)


if __name__ == '__main__':
    os.umask(0o077)
    TAKES.mkdir(parents=True, exist_ok=True)
    server = HTTPServer(('127.0.0.1', 0), Handler)
    server.address = '127.0.0.1:%s' % server.server_port
    url = 'http://'+server.address+'/'
    print(url, '· Beenden mit Ctrl+C', flush=True)
    if '--test' not in sys.argv:
        webbrowser.open(url)
    server.serve_forever()
