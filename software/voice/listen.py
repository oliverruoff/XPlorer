"""Local wake word and transcription using ALSA and an installed Vosk model."""
from contextlib import contextmanager
import json
import os
import signal
import subprocess
import sys
import time

from vosk import KaldiRecognizer, Model, SetLogLevel


RATE = 16000
WAKE_WORD = 'explorer'


def emit(kind, **fields):
    print(json.dumps(dict(type=kind, **fields)), flush=True)


@contextmanager
def microphone():
    with subprocess.Popen(
        ['arecord', '-q', '-D', os.getenv('XPLORER_MIC', 'default'), '-t', 'raw',
         '-f', 'S16_LE', '-r', str(RATE), '-c', '1'],
        stdout=subprocess.PIPE,
    ) as process:
        try:
            yield process.stdout
        finally:
            process.terminate()


def detect(model):
    recognizer = KaldiRecognizer(model, RATE, json.dumps([WAKE_WORD, '[unk]']))
    with microphone() as audio:
        while block := audio.read(1600):
            if recognizer.AcceptWaveform(block):
                result = json.loads(recognizer.Result()).get('text', '')
                if result == WAKE_WORD:
                    return
    raise RuntimeError('Microphone capture ended')


def utterance(model):
    recognizer = KaldiRecognizer(model, RATE)
    deadline = time.monotonic() + 8
    with microphone() as audio:
        while time.monotonic() < deadline and (block := audio.read(1600)):
            if recognizer.AcceptWaveform(block):
                result = json.loads(recognizer.Result()).get('text', '')
                if result:
                    return result
    return json.loads(recognizer.FinalResult()).get('text', '')


def main():
    SetLogLevel(-1)
    model = Model(os.environ['XPLORER_VOSK_MODEL'])
    emit('ready')
    while True:
        detect(model)
        emit('wake', word='Explorer')
        command = sys.stdin.readline().strip()
        if not command:
            return
        if command == 'capture':
            time.sleep(.15)
            text = utterance(model)
            if text:
                emit('transcript', text=text)


def terminate(_signal, _frame):
    raise SystemExit(0)


if __name__ == '__main__':
    signal.signal(signal.SIGTERM, terminate)
    main()
