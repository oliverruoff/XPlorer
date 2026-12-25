"""Keep the Piper model warm. One JSON request and one PCM response per line."""
import base64
import json
import os
import sys
from pathlib import Path

from piper_tts import PiperVoice, SynthesisConfig

default = Path(os.environ["XPLORER_PIPER_MODEL"])
custom = default.parent / 'studio' / 'alfi.onnx'
loaded = None
for line in sys.stdin:
    request = json.loads(line)
    model = custom if request.get('studio') else default
    key = (model, model.stat().st_mtime_ns)
    if key != loaded:
        voice = PiperVoice.load(str(model))
        loaded = key
    config = SynthesisConfig(length_scale=request["length"], volume=0.68)
    pcm = b"".join(chunk.audio_int16_bytes for chunk in voice.synthesize(request["text"], config))
    print(base64.b64encode(pcm).decode("ascii"), flush=True)
