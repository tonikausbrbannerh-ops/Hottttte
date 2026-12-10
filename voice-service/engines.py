"""Pinned local speech engines. This module imports ML dependencies only when required."""

from collections import OrderedDict
from hashlib import file_digest
import io
import multiprocessing
import os
from pathlib import Path
from queue import Empty, Queue
import sys
from threading import Thread
from unittest.mock import patch
import wave


MODELS = {
    'stt': ('Systran/faster-whisper-small', '536b0662742c02347bc0e980a01041f333bce120', {
        'config.json': 2370, 'model.bin': 483546902, 'tokenizer.json': 2203239, 'vocabulary.txt': 459861,
    }),
    'clone': ('ResembleAI/chatterbox', '5bb1f6ee58e50c3b8d408bc82a6d3740c2db6e18', {
        've.pt': 5698626, 's3gen.pt': 1057165844, 't3_mtl23ls_v2.safetensors': 2143989752,
        'grapheme_mtl_merged_expanded_v1.json': 69989,
    }),
}
TIMEOUTS = {'stt': 120, 'clone': 240, 'warm-clone': 240}
CLONE_EXAGGERATION = 0.4
CLIP_CACHE_BYTES = 4 * 1024 * 1024
CLIP_CACHE_COUNT = 8


class EngineError(RuntimeError):
    """An error suitable for display without logging user input or provider details."""

    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


def model_directory(root, kind):
    return Path(root) / kind / MODELS[kind][1]


def model_ready(root, kind):
    folder = model_directory(root, kind)
    for name, size in MODELS[kind][2].items():
        path = folder / name
        try:
            if not path.is_file() or path.stat().st_size != size:
                return False
        except OSError:
            return False
    return True


def download_models(root, kinds):
    from huggingface_hub import snapshot_download

    for kind in kinds:
        repo, revision, files = MODELS[kind]
        folder = model_directory(root, kind)
        folder.mkdir(parents=True, mode=0o700, exist_ok=True)
        snapshot_download(repo_id=repo, revision=revision, local_dir=folder,
                          allow_patterns=list(files), token=False, max_workers=3)
        if not model_ready(root, kind):
            raise RuntimeError(f'Die Modelldateien für {kind} fehlen oder sind unvollständig.')


def wav_bytes(pcm, sample_rate):
    buffer = io.BytesIO()
    with wave.open(buffer, 'wb') as audio:
        audio.setnchannels(1)
        audio.setsampwidth(2)
        audio.setframerate(sample_rate)
        audio.writeframes(pcm)
    return buffer.getvalue()


def load_german_chatterbox(folder, device):
    from chatterbox.models.tokenizers.tokenizer import ChineseCangjieConverter
    from chatterbox.mtl_tts import ChatterboxMultilingualTTS

    def omit_segmenter(converter):
        converter.segmenter = None

    # Chatterbox 0.1.7 eagerly prepares a Chinese tokenizer that can download a PKUSEG model.
    # German tokenization does not use either Chinese resource.
    with (
        patch.object(ChineseCangjieConverter, '_load_cangjie_mapping', lambda _converter, _model_dir=None: None),
        patch.object(ChineseCangjieConverter, '_init_segmenter', omit_segmenter),
    ):
        return ChatterboxMultilingualTTS.from_local(folder, device)


class LocalEngine:
    def __init__(self, root, threads, device):
        self.root = root
        self.threads = threads
        self.device = device
        self.whisper = None
        self.chatterbox = None
        self.clone_reference = None
        self.clips = OrderedDict()
        self.clip_bytes = 0

    def transcribe(self, pcm):
        import numpy as np
        from faster_whisper import WhisperModel

        if self.whisper is None:
            self.whisper = WhisperModel(str(model_directory(self.root, 'stt')), device='cpu', compute_type='int8',
                                        cpu_threads=self.threads, num_workers=1, local_files_only=True)
        signal = np.frombuffer(pcm, dtype='<i2').astype(np.float32) / 32768
        segments, _ = self.whisper.transcribe(signal, language='de', task='transcribe', beam_size=5,
                                              vad_filter=True, condition_on_previous_text=False)
        return ''.join(segment.text for segment in segments).strip()

    def prepare_clone(self, reference):
        import torch

        with Path(reference).open('rb') as recording:
            fingerprint = file_digest(recording, 'sha256').digest()
        if self.chatterbox is None:
            if self.device == 'cuda' and not torch.cuda.is_available():
                raise EngineError(503, 'CUDA ist auf diesem Computer nicht verfügbar.')
            if self.device == 'mps' and not torch.backends.mps.is_available():
                raise EngineError(503, 'Metal ist auf diesem Computer nicht verfügbar.')
            torch.set_num_threads(self.threads)
            self.chatterbox = load_german_chatterbox(model_directory(self.root, 'clone'), self.device)
        if self.clone_reference == fingerprint:
            return
        self.clips.clear()
        self.clip_bytes = 0
        self.clone_reference = None
        with torch.inference_mode():
            self.chatterbox.prepare_conditionals(str(reference), exaggeration=CLONE_EXAGGERATION)
        self.clone_reference = fingerprint

    def synthesize(self, text, reference):
        self.prepare_clone(reference)
        if text in self.clips:
            self.clips.move_to_end(text)
            return self.clips[text]
        clip = self.render_clip(text)
        if len(clip) <= CLIP_CACHE_BYTES:
            while len(self.clips) >= CLIP_CACHE_COUNT or self.clip_bytes + len(clip) > CLIP_CACHE_BYTES:
                _, removed = self.clips.popitem(last=False)
                self.clip_bytes -= len(removed)
            self.clips[text] = clip
            self.clip_bytes += len(clip)
        return clip

    def render_clip(self, text):
        import numpy as np
        import torch

        with torch.inference_mode():
            audio = self.chatterbox.generate(text, language_id='de', exaggeration=CLONE_EXAGGERATION)
        samples = audio.detach().cpu().float().numpy().reshape(-1)
        sample_rate = self.chatterbox.sr
        if not samples.size or samples.size > 120 * sample_rate or not np.isfinite(samples).all():
            raise EngineError(502, 'Das Stimmmodell hat keine gültige Audiodatei erzeugt.')
        pcm = (np.clip(samples, -1, 1) * 32767).astype('<i2').tobytes()
        return wav_bytes(pcm, sample_rate)


def no_network(event, _arguments):
    if event in {'socket.connect', 'socket.getaddrinfo', 'socket.gethostbyname', 'socket.gethostbyaddr',
                 'socket.getnameinfo', 'socket.sendto'}:
        raise PermissionError('Network calls are disabled in the local speech model process.')


def worker_loop(connection, root, threads, device):
    os.environ['HF_HUB_OFFLINE'] = '1'
    os.environ['TRANSFORMERS_OFFLINE'] = '1'
    os.environ['HF_HUB_DISABLE_TELEMETRY'] = '1'
    os.environ['TOKENIZERS_PARALLELISM'] = 'false'
    os.environ.pop('HOTTEAI_VOICE_TOKEN', None)
    os.environ.pop('HEYGEN_API_KEY', None)
    os.environ.pop('HF_TOKEN', None)
    sys.addaudithook(no_network)
    engine = LocalEngine(root, threads, device)
    operations = {'stt': engine.transcribe, 'clone': engine.synthesize, 'warm-clone': engine.prepare_clone}
    with connection:
        while True:
            try:
                kind, inputs = connection.recv()
            except EOFError:
                return
            try:
                operation = operations[kind]
                connection.send((200, operation(*inputs)))
            except EngineError as error:
                connection.send((error.status, str(error)))
            except ImportError:
                connection.send((503, 'Die Python-Abhängigkeiten für diese Sprachfunktion fehlen.'))
            except Exception as error:
                # The request contents and recording path stay out of service logs.
                print(f'Sprachmodell {kind}: {type(error).__name__}', flush=True)
                connection.send((502, 'Das lokale Sprachmodell konnte die Anfrage nicht verarbeiten.'))


class ModelProcess:
    """One warm worker, forcibly reaped on timeout, with no background request queue."""

    def __init__(self, root, threads=4, device='cpu'):
        self.root = root
        self.threads = threads
        self.device = device
        self.process = None
        self.connection = None

    def start(self):
        if self.process is not None and self.process.is_alive():
            return
        self.close()
        context = multiprocessing.get_context('spawn')
        parent, child = context.Pipe()
        process = context.Process(target=worker_loop, args=(child, self.root, self.threads, self.device), daemon=True)
        try:
            process.start()
        except BaseException:
            parent.close()
            raise
        finally:
            child.close()
        self.connection = parent
        self.process = process

    def close(self):
        if self.process is not None:
            if self.process.is_alive():
                self.process.terminate()
                self.process.join(2)
                if self.process.is_alive():
                    self.process.kill()
                    self.process.join(2)
            self.process.close()
            self.process = None
        if self.connection is not None:
            self.connection.close()
            self.connection = None

    def request(self, kind, *inputs):
        if not model_ready(self.root, 'clone' if kind == 'warm-clone' else kind):
            raise EngineError(503, 'Die lokalen Modelldateien fehlen. Lade sie zuerst am Sprachcomputer herunter.')
        self.start()
        result = Queue(maxsize=1)
        connection = self.connection

        def exchange():
            try:
                connection.send((kind, inputs))
                result.put(connection.recv())
            except (OSError, EOFError):
                result.put((502, 'Der Sprachprozess wurde unterbrochen.'))

        Thread(target=exchange, daemon=True).start()
        try:
            status, value = result.get(timeout=TIMEOUTS[kind])
        except Empty:
            self.close()
            raise EngineError(504, 'Die lokale Sprachverarbeitung hat das Zeitlimit erreicht.') from None
        if status != 200:
            if status != 503:
                self.close()
            raise EngineError(status, value)
        return value
