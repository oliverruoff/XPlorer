"""Fine-tune a German Piper voice, then export a portable model and preview."""
import argparse
import os
from pathlib import Path
import subprocess
import sys
import wave

from studio import DATA, TAKES, recordings
from clone import VARIANTS, BUTLER


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--epochs', type=int, default=10)
    parser.add_argument('--smoke', action='store_true')
    parser.add_argument('--variant', choices={**VARIANTS, **BUTLER})
    args = parser.parse_args()
    os.umask(0o077)
    if args.smoke and args.variant:
        parser.error('Testlauf und Klon getrennt starten.')
    base = DATA/'klon'/args.variant if args.variant else DATA
    output = base / ('testlauf' if args.smoke else 'training')
    source = output if args.smoke else base if args.variant else TAKES
    output.mkdir(exist_ok=True)
    os.chdir(output)
    if args.smoke:
        import numpy as np
        samples = (8000*np.sin(np.arange(44100)*.06)).astype('<i2')
        with wave.open('test.wav', 'wb') as f:
            f.setparams((1, 2, 22050, 0, 'NONE', ''))
            f.writeframes(samples.tobytes())
        Path('metadata.csv').write_text('test.wav|Hallo Welt.\n'*12)
    elif args.variant:
        rows = (source/'checked.csv').read_text().splitlines()
        duration = 0
        for row in rows:
            with wave.open(str(source/row.split('|')[0])) as clip:
                duration += clip.getnframes()/clip.getframerate()
        if len(rows)<40 or duration<210:
            sys.exit('Zu wenige geprüfte Sätze. Bitte mehr Sprachmaterial erzeugen.')
    elif len(recordings()) < 50 or sum(recordings().values()) < 300:
        sys.exit('Für einen ersten Versuch mindestens 50 Sätze und fünf Minuten aufnehmen. Ziel: 30–60 Minuten.')

    import torch
    from lightning.pytorch import Trainer, seed_everything
    from lightning.pytorch.callbacks import ModelCheckpoint
    from piper_tts.train.checkpoint import allow_checkpoint_paths
    from piper_tts.train.vits.dataset import VitsDataModule
    from piper_tts.train.vits.lightning import VitsModel
    allow_checkpoint_paths()
    torch.set_num_threads(min(6, os.cpu_count() or 1))
    seed_everything(42)
    data = VitsDataModule(csv_path=source/('checked.csv' if args.variant else 'metadata.csv'), audio_dir=source,
                          cache_dir=output/'cache', config_path=output/'alfi.onnx.json',
                          espeak_voice='de', voice_name='alfi', batch_size=2,
                          num_workers=0, num_test_examples=0, trim_silence=not args.smoke)
    last = output/'last.ckpt'
    resume = last.exists() and not args.smoke
    base_model = 'thorsten.ckpt' if args.variant in BUTLER else 'kerstin.ckpt'
    model = VitsModel(num_symbols=256, mos_metric=None,
                      warmstart_ckpt=None if resume else str(DATA/base_model))
    checkpoint = ModelCheckpoint(dirpath=output, save_last=True, save_top_k=0)
    trainer = Trainer(accelerator='cpu', devices=1, logger=False, callbacks=[checkpoint],
                      max_epochs=1 if args.smoke else args.epochs, num_sanity_val_steps=0,
                      limit_train_batches=1 if args.smoke else 1.0)
    trainer.fit(model, datamodule=data, ckpt_path=str(last) if resume else None)
    subprocess.run([sys.executable, '-m', 'piper_tts.train.export_onnx',
                    '--checkpoint', str(last), '--output-file', 'alfi.onnx'], check=True)
    from piper_tts import PiperVoice
    voice = PiperVoice.load('alfi.onnx')
    with wave.open('Hoerprobe.wav', 'wb') as f:
        voice.synthesize_wav('Sehr wohl, Sir. Darf ich vorschlagen, dass wir die Treppe heute auslassen?'
                             if args.variant in BUTLER else 'Huhu! Lust auf eine kleine Entdeckungsreise?', f)
    print('Fertig:', output/'Hoerprobe.wav')


if __name__ == '__main__':
    main()
