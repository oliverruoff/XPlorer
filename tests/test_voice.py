import importlib.util
import io
from pathlib import Path
import sys
import unittest
from unittest.mock import patch, Mock


class BufferedCommandTest(unittest.TestCase):
    def setUp(self):
        directory = Path(__file__).resolve().parents[1] / 'software' / 'voice'
        spec = importlib.util.spec_from_file_location('listener', directory / 'listen.py')
        listener = importlib.util.module_from_spec(spec)
        vosk = Mock()
        with patch.dict(sys.modules, vosk=vosk), patch.object(sys, 'path', [str(directory), *sys.path]):
            spec.loader.exec_module(listener)
        self.listener, self.vosk = listener, vosk

    def test_trained_wake_scores_only_completed_phrases(self):
        listener = self.listener
        audio = io.BytesIO(bytes(listener.BLOCK * 6))
        trained = dict(name='Alfi', threshold=76, examples=[dict(blocks=1)])
        with patch.object(listener, 'select', return_value=([], [], [])), \
                patch.object(listener, 'emit'), patch.object(listener, 'Phrase') as phrase, \
                patch.object(listener, 'score', side_effect=[75, 76]) as score:
            phrase.return_value.feed.side_effect = [None, [1], [2]]
            phrase.return_value.blocks = [1]
            phrase.return_value.quiet = False
            self.assertEqual(listener.detect(None, [], audio, trained), ('Alfi', 76, False, [2]))
            self.assertEqual(score.call_count, 2)
            self.assertEqual(audio.read(), b'')

    def test_vosk_receives_bytes_for_buffered_wake_audio(self):
        listener, vosk = self.listener, self.vosk
        decoder = vosk.KaldiRecognizer.return_value
        decoder.AcceptWaveform.return_value = False
        decoder.FinalResult.return_value = '{"text":"hallo"}'
        for recording in (None, bytearray()):
            decoder.reset_mock()
            text = listener.utterance(None, io.BytesIO(b'cd'), prefix=bytearray(b'ab'), recording=recording)
            self.assertEqual(text, 'hallo')
            blocks = [call.args[0] for call in decoder.AcceptWaveform.call_args_list]
            self.assertTrue(all(isinstance(block, bytes) for block in blocks))
            self.assertEqual(blocks, [b'ab', b'cd'])
            if recording is not None:
                self.assertEqual(recording, b'abcd')

    def test_dictionary_waits_for_confident_complete_word(self):
        listener = self.listener
        decoder = self.vosk.KaldiRecognizer.return_value
        decoder.AcceptWaveform.side_effect = [False, False, True, True, True]
        decoder.PartialResult.return_value = '{"partial":"explorer"}'
        decoder.Result.side_effect = ['{"text":"[unk] explorer","result":[{"conf":1}]}',
                                      '{"text":"explorer","result":[{"conf":0.55}]}',
                                      '{"text":"explorer","result":[{"conf":0.97}]}']
        audio = io.BytesIO(bytes(listener.BLOCK * 10))
        with patch.object(listener, 'select', return_value=([], [], [])), patch.object(listener, 'emit'):
            self.assertEqual(listener.detect(None, ['explorer'], audio, None), ('explorer', None, False, None))
            self.assertEqual(audio.read(), b'')

    def test_trained_wake_rejects_flat_reversed_and_negative_examples(self):
        frames = [[90 if i // 8 == j else -8 for j in range(12)] for i in range(24)]
        example = dict(blocks=26, frames=frames)
        known = [example] * 3
        score = self.listener.score
        self.assertGreaterEqual(score(example, known), 95)
        self.assertLess(score(dict(blocks=24, frames=frames[::-1]), known), 76)
        self.assertEqual(score(dict(blocks=26, frames=[frames[0]]*24), known), 0)
        self.assertEqual(score(example, known, [example]), 0)
        self.assertEqual(score(dict(blocks=55, frames=frames), known), 0)

    def test_constant_noise_does_not_permanently_block_detection(self):
        phrase = self.listener.Phrase()
        def block(amplitude):
            return self.listener.array('h', [amplitude, -amplitude] * 160).tobytes()
        for _ in range(230):
            self.assertIsNone(phrase.feed(block(210)))
        for _ in range(26):
            phrase.feed(block(1800))
        for _ in range(12):
            result = phrase.feed(block(210))
        self.assertEqual(result['blocks'], 26)
