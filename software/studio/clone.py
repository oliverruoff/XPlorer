"""Use the Mac GPU to make local audition clips or a Piper training corpus."""
import argparse
import os
import hashlib

os.environ['HF_HUB_OFFLINE'] = '1'
os.environ['HF_HUB_DISABLE_TELEMETRY'] = '1'
os.umask(0o077)

from studio import DATA, TAKES, PROMPTS

VARIANTS = {'Abenteuer': 0, 'Hoppla': 5, 'Gute Nacht': 6}
BUTLER = {'Salon': 0, 'Bibliothek': 1, 'Kaminzimmer': 2}
SAMPLE = 'Na, was machen wir heute? Ich hab schon ganz kribbelige Räder!'
BUTLER_SAMPLE = 'Sehr wohl, Sir. Darf ich vorschlagen, dass wir die Treppe heute auslassen?'


def main():
    import numpy as np
    import soundfile as sf
    from scipy.signal import resample_poly
    import mlx.core as mx
    from mlx_audio.tts.utils import load_model

    parser = argparse.ArgumentParser()
    parser.add_argument('--variant', choices={**VARIANTS, **BUTLER})
    parser.add_argument('--butler', action='store_true')
    parser.add_argument('--minutes', type=int, default=30, choices=range(5, 61))
    args = parser.parse_args()
    butler = args.butler or args.variant in BUTLER
    source = DATA/'butler' if butler else TAKES
    takes = [row.split('|', 1) for row in (source/'metadata.csv').read_text().splitlines()]
    model = load_model(str(DATA/'qwen'))
    for variant, index in (BUTLER if butler else VARIANTS).items():
        if args.variant and args.variant != variant:
            continue
        file, transcript = takes[min(index, len(takes)-1)]
        pcm, rate = sf.read(source/file)
        assert rate == 22050 and pcm.ndim == 1
        speech = np.flatnonzero(abs(pcm) > max(abs(pcm))*.035)
        pcm = pcm[max(0, speech[0]-4000):speech[-1]+4000]
        ref = mx.array(resample_poly(pcm*.72/max(abs(pcm)), 160, 147).astype('float32'))
        folder = DATA/'klon'/variant
        folder.mkdir(parents=True, exist_ok=True)
        if args.variant:
            from sentences import sentences
            lines = sentences(butler)
        else:
            lines = [BUTLER_SAMPLE if butler else SAMPLE]
        seconds = 0
        entries = []
        for i, text in enumerate(lines):
            key = hashlib.sha256((file+transcript+text).encode()).hexdigest()[:16]
            output = folder/(key+'.wav' if args.variant else 'Hoerprobe.wav')
            if not output.exists():
                print(variant, i+1, text, flush=True)
                mx.random.seed(123+i)
                chunks = list(model.generate(text=text, lang_code='german', ref_audio=ref,
                                             ref_text=transcript, temperature=.72, max_tokens=170))
                samples = np.concatenate([np.asarray(c.audio).reshape(-1) for c in chunks])
                sr = chunks[0].sample_rate
                if not np.isfinite(samples).all() or not .9 < len(samples)/sr < 13 or max(abs(samples)) < .01:
                    print('Ungültige Aufnahme übersprungen', flush=True)
                    continue
                samples = resample_poly(samples, 22050, sr)
                temp = output.with_suffix('.tmp.wav')
                sf.write(temp, samples*.8/max(abs(samples)), 22050, subtype='PCM_16')
                temp.replace(output)
                mx.clear_cache()
            seconds += sf.info(output).duration
            if args.variant:
                entries.append(f'{output.name}|{text}\n')
                part = folder/'metadata.tmp'
                part.write_text(''.join(entries))
                part.replace(folder/'metadata.csv')
                if seconds >= args.minutes*60:
                    break
        print(variant, round(seconds, 1), 'Sekunden', flush=True)
        if args.variant and seconds < args.minutes*60:
            raise SystemExit('Ziel noch nicht erreicht. Bitte weitere Sätze ergänzen.')


if __name__ == '__main__':
    main()
