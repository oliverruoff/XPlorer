"""Local wake word and transcription using ALSA and an installed Vosk model."""
from contextlib import contextmanager
from array import array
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
SHORT = ('stopp', 'stop', 'halt', 'hallo', 'wie geht es dir', 'wie geht es',
         'wie voll ist dein akku', 'wie viel akku hast du', 'gute nacht')


def short_command(model, pcm):
    """Only accept high-confidence, multiword replies from restricted decoding."""
    grammar = json.dumps([*SHORT, 'nicht', 'bitte', 'kein', 'nick mal', 'schau nach links',
                          'schau nach rechts', 'mach mal', 'nein', 'ja', '[unk]'])
    decoder = KaldiRecognizer(model, RATE, grammar)
    decoder.SetWords(True)
    decoder.AcceptWaveform(pcm)
    result = json.loads(decoder.FinalResult())
    words = result.get('result', [])
    if result.get('text') in SHORT and len(words) >= 2 and min(w['conf'] for w in words) >= .9:
        return result['text']
    return None


def emit(kind, **fields):
    print(json.dumps(dict(type=kind, **fields)), flush=True)


@contextmanager
def microphone():
    with subprocess.Popen(
        ['arecord', '-q', '-D', os.getenv('XPLORER_MIC', 'default'), '-t', 'raw',
         '-f', 'S16_LE', '-r', str(RATE), '-c', '1', '--period-time=20000', '--buffer-time=160000'],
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
    examples = trained['examples'] if trained else []
    partial = ''
    while True:
        if sys.stdin in select([audio, sys.stdin], [], [])[0]:
            action = sys.stdin.readline().strip()
            if action == 'pause':
                return '', None, False
            if action in ('follow', 'follow-cloud'):
                return None, None, action == 'follow-cloud'
            raise SystemExit
        block = audio.read(BLOCK * 2)
        if not block:
            break
        if not ready:
            emit('ready')
            ready = True
        if phrase:
            features = phrase.feed(block)
            if features:
                value = score(features, examples)
                if value >= trained['threshold']:
                    return trained['name'], value, False
        if recognizer:
            final = recognizer.AcceptWaveform(block)
            result = (json.loads(recognizer.Result()).get('text', '') if final else
                      json.loads(recognizer.PartialResult()).get('partial', ''))
            tokens = result.split()
            while tokens and tokens[0] == '[unk]':
                tokens.pop(0)
            while tokens and tokens[-1] == '[unk]':
                tokens.pop()
            match = ' '.join(tokens)
            if match in wake_words and (final or partial == match):
                return match, None, False
            partial = '' if final else match
    raise RuntimeError('Microphone capture ended')


def utterance(model, audio, on_ready=None, recording=None, prefix=b'', fast=False):
    recognizer = KaldiRecognizer(model, RATE)
    if on_ready:
        block = audio.read(1600)
        if not block:
            raise RuntimeError('Microphone capture ended')
        recognizer.AcceptWaveform(block)
        on_ready()
    deadline = time.monotonic() + 8
    remaining = 256000
    heard = quiet = peak = 0
    checked = False
    clip = bytearray()
    while remaining > 0:
        # Vosk's CFFI binding accepts bytes, not the mutable wake buffer.
        block = bytes(prefix) if prefix else audio.read(min(remaining, 1600))
        prefix = b''
        if time.monotonic() >= deadline or not block:
            break
        remaining -= len(block)
        if recording is not None:
            recording.extend(block)
        complete = recognizer.AcceptWaveform(block)
        if complete:
            result = json.loads(recognizer.Result()).get('text', '')
            if result:
                return result
        if fast:
            clip.extend(block)
            samples = array('h', block)
            mean = sum(samples) / len(samples)
            rms = (sum((s - mean)**2 for s in samples) / len(samples))**.5
            peak = max(peak, rms)
            if rms > max(130, peak * .045):
                heard += len(samples)
                quiet = 0
            else:
                quiet += len(samples)
            if heard >= RATE * .15 and quiet >= RATE * .30 and not checked and len(clip) <= 96000:
                checked = True
                command = short_command(model, bytes(clip))
                if command:
                    return command
            if heard >= RATE * .15 and quiet >= RATE * .60 and not complete:
                if json.loads(recognizer.PartialResult()).get('partial'):
                    break
    return json.loads(recognizer.FinalResult()).get('text', '')


def command_after_cue(audio):
    buffered = bytearray()
    while True:
        readable, _, _ = select([audio, sys.stdin], [], [])
        if audio in readable:
            block = audio.read1(1600)
            if not block:
                raise RuntimeError('Microphone capture ended')
            buffered.extend(block)
            del buffered[:-19200]
        if sys.stdin in readable:
            return sys.stdin.readline().strip(), buffered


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
    fast = os.getenv('XPLORER_COMMAND_LANGUAGE') == 'de'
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
            word, confidence, follow_cloud = detect(model, wake_words, audio, trained)
            if word == '':
                emit('paused')
                # Discard the speaker's own output while keeping Vosk warm.
                command, _ = command_after_cue(audio)
                if command != 'resume':
                    return
                continue
            if word is None:
                emit('follow')
                recording = bytearray() if follow_cloud else None
                text = utterance(model, audio, recording=recording, fast=fast)
                extra = {'pcm': base64.b64encode(recording).decode('ascii')} if recording and text.strip() else {}
                emit('transcript', text=text, follow=True, **extra)
                continue
            emit('wake', word=word, confidence=confidence)
            command, prefix = command_after_cue(audio)
            if not command:
                return
            if command == 'capture-cloud':
                recording = bytearray()
                text = utterance(model, audio, recording=recording, prefix=prefix, fast=fast)
                emit('transcript', text=text, pcm=base64.b64encode(recording).decode('ascii'))
            elif command == 'capture':
                emit('transcript', text=utterance(model, audio, prefix=prefix, fast=fast))


def terminate(_signal, _frame):
    raise SystemExit(0)


if __name__ == '__main__':
    signal.signal(signal.SIGTERM, terminate)
    main()
