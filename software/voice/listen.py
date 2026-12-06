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


def detect(model, wake_words):
    recognizer = KaldiRecognizer(model, RATE, json.dumps([*wake_words, '[unk]']))
    with microphone() as audio:
        ready = False
        while block := audio.read(1600):
            if not ready:
                emit('ready')
                ready = True
            if recognizer.AcceptWaveform(block):
                result = json.loads(recognizer.Result()).get('text', '')
                tokens = result.split()
                while tokens and tokens[0] == '[unk]':
                    tokens.pop(0)
                while tokens and tokens[-1] == '[unk]':
                    tokens.pop()
                match = ' '.join(tokens)
                if match in wake_words:
                    return match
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
    if len(sys.argv) == 3 and sys.argv[1] == '--check-word':
        missing = [word for word in sys.argv[2].split() if model.vosk_model_find_word(word) < 0]
        print(json.dumps(missing))
        return
    wake_words = [word.lower() for word in json.loads(os.getenv('XPLORER_WAKE_WORDS', '["Explorer"]'))]
    if not wake_words:
        return
    while True:
        word = detect(model, wake_words)
        emit('wake', word=word)
        command = sys.stdin.readline().strip()
        if not command:
            return
        if command == 'capture':
            time.sleep(.15)
            text = utterance(model)
            emit('transcript', text=text)


def terminate(_signal, _frame):
    raise SystemExit(0)


if __name__ == '__main__':
    signal.signal(signal.SIGTERM, terminate)
    main()
