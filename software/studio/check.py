"""Screen synthetic takes for skipped words and repetitions before training."""
import argparse
from difflib import SequenceMatcher
import re
import wave

from clone import DATA, VARIANTS, BUTLER


def normalize(line):
    return re.sub(r'\W+', '', line.casefold())


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('variant', choices={**VARIANTS, **BUTLER})
    args = parser.parse_args()
    from faster_whisper import WhisperModel
    model = WhisperModel('base', device='cpu', compute_type='int8', local_files_only=True)
    folder = DATA/'klon'/args.variant
    passed, rejected = [], []
    seconds = 0
    for row in (folder/'metadata.csv').read_text().splitlines():
        name, text = row.split('|', 1)
        path = folder/name
        transcript = path.with_suffix('.txt')
        if not transcript.exists():
            parts, _ = model.transcribe(str(path), language='de', beam_size=2)
            transcript.write_text(' '.join(p.text for p in parts))
        heard = transcript.read_text()
        score = SequenceMatcher(None, normalize(text), normalize(heard)).ratio()
        if score < .83:
            rejected.append(f'{row}|{heard}\n')
            continue
        with wave.open(str(path)) as clip:
            seconds += clip.getnframes()/clip.getframerate()
        passed.append(row+'\n')
    (folder/'checked.csv').write_text(''.join(passed))
    (folder/'rejected.csv').write_text(''.join(rejected))
    print(f'{len(passed)} freigegeben, {len(rejected)} aussortiert, {seconds:.1f} Sekunden.')


if __name__ == '__main__':
    main()
