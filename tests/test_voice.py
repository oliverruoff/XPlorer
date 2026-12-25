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
            self.assertEqual(listener.detect(None, [], audio, trained), ('Alfi', 76, False))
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
