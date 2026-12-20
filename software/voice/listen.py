"""Local wake word and transcription using ALSA and an installed Vosk model."""
from contextlib import contextmanager
import base64
import json
import os
from select import select
import signal
import subprocess
import sys
import time

from vosk import KaldiRecognizer, Model, SetLogLevel
from trained_wake import BLOCK, Phrase, score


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


def detect(model, wake_words, audio, trained):
    recognizer = KaldiRecognizer(model, RATE, json.dumps([*wake_words, '[unk]'])) if wake_words else None
    phrase = Phrase() if trained else None
    ready = False
    while len(block := audio.read(BLOCK * 2)) == BLOCK * 2:
        if not ready:
            emit('ready')
            ready = True
        if phrase:
            features = phrase.feed(block)
            if features and score(features, trained['examples']) >= trained['threshold']:
                return trained['name']
        if recognizer and recognizer.AcceptWaveform(block):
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


def utterance(model, audio, on_ready=None, recording=None):
    recognizer = KaldiRecognizer(model, RATE)
    if on_ready:
        block = audio.read(1600)
        if not block:
            raise RuntimeError('Microphone capture ended')
        recognizer.AcceptWaveform(block)
        on_ready()
    deadline = time.monotonic() + 8
    for _ in range(160):
        if time.monotonic() >= deadline or not (block := audio.read(1600)):
            break
        if recording is not None:
            recording.extend(block)
        if recognizer.AcceptWaveform(block):
            result = json.loads(recognizer.Result()).get('text', '')
            if result:
                return result
    return json.loads(recognizer.FinalResult()).get('text', '')


def command_after_cue(audio):
    # Discard microphone samples during playback so the cue cannot enter the transcript.
    while True:
        readable, _, _ = select([audio, sys.stdin], [], [])
        if audio in readable and not audio.read1(1600):
            raise RuntimeError('Microphone capture ended')
        if sys.stdin in readable:
            return sys.stdin.readline().strip()


def main():
    if sys.argv[1:] == ['--capture-trained-wake']:
        phrase = Phrase()
        with microphone() as audio:
            ready = False
            while len(block := audio.read(BLOCK * 2)) == BLOCK * 2:
                if not ready:
                    emit('ready')
                    ready = True
                features = phrase.feed(block)
                if features:
                    profile = json.loads(os.getenv('XPLORER_TRAINED_WAKE', 'null'))
                    if profile:
                        emit('wake-score', score=score(features, profile['examples']))
                    else:
                        emit('wake-example', example=features)
                    return
        return
    SetLogLevel(-1)
    model = Model(os.environ['XPLORER_VOSK_MODEL'])
    if sys.argv[1:] == ['--capture-wake-word']:
        with microphone() as audio:
            emit('transcript', text=utterance(model, audio, lambda: emit('ready')))
        return
    if len(sys.argv) == 3 and sys.argv[1] == '--check-word':
        missing = [word for word in sys.argv[2].split() if model.vosk_model_find_word(word) < 0]
        print(json.dumps(missing))
        return
    wake_words = [word.lower() for word in json.loads(os.getenv('XPLORER_WAKE_WORDS', '["Explorer"]'))]
    trained = json.loads(os.getenv('XPLORER_TRAINED_WAKE', 'null'))
    if not wake_words and not trained:
        return
    with microphone() as audio:
        while True:
            word = detect(model, wake_words, audio, trained)
            emit('wake', word=word)
            command = command_after_cue(audio)
            if not command:
                return
            if command == 'capture-cloud':
                recording = bytearray()
                text = utterance(model, audio, recording=recording)
                emit('transcript', text=text, pcm=base64.b64encode(recording).decode('ascii'))
            elif command == 'capture':
                emit('transcript', text=utterance(model, audio))


def terminate(_signal, _frame):
    raise SystemExit(0)


if __name__ == '__main__':
    signal.signal(signal.SIGTERM, terminate)
    main()
