"""Transcribe one bounded 16 kHz PCM recording locally with Vosk."""
import json
import os
import sys
import wave
from io import BytesIO

from vosk import KaldiRecognizer, Model, SetLogLevel


def main():
    SetLogLevel(-1)
    model = Model(os.environ['XPLORER_VOSK_MODEL'])
    parts = []
    with wave.open(BytesIO(sys.stdin.buffer.read(320_045)), 'rb') as audio:
        if (audio.getframerate(), audio.getnchannels(), audio.getsampwidth()) != (16000, 1, 2):
            raise ValueError('Expected mono 16 kHz PCM')
        recognizer = KaldiRecognizer(model, audio.getframerate())
        while block := audio.readframes(1600):
            if recognizer.AcceptWaveform(block):
                parts.append(json.loads(recognizer.Result()).get('text', ''))
        parts.append(json.loads(recognizer.FinalResult()).get('text', ''))
    print(json.dumps({'text': ' '.join(part for part in parts if part)}))


if __name__ == '__main__':
    main()
