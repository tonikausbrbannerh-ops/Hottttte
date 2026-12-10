from contextlib import nullcontext
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from engines import CLIP_CACHE_COUNT, CLONE_EXAGGERATION, LocalEngine, ModelProcess, EngineError


class LocalVoiceWarmup(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.reference = self.root / 'profile.wav'
        self.reference.write_bytes(b'old voice reference')
        self.torch = SimpleNamespace(inference_mode=nullcontext, set_num_threads=Mock())
        self.enterContext(patch.dict(sys.modules, {'torch': self.torch}))
        self.chatterbox = Mock()
        self.loader = self.enterContext(patch('engines.load_german_chatterbox', return_value=self.chatterbox))
        self.engine = LocalEngine(self.root, 2, 'cpu')
        self.render = self.enterContext(patch.object(self.engine, 'render_clip', return_value=b'audio'))

    def test_prewarm_loads_and_conditions_once_with_repeat_cache(self):
        self.engine.prepare_clone(self.reference)
        self.render.assert_not_called()
        self.assertEqual(self.engine.synthesize('Moin', self.reference), b'audio')
        self.assertEqual(self.engine.synthesize('Moin', self.reference), b'audio')
        self.engine.synthesize('Guten Abend', self.reference)
        self.loader.assert_called_once()
        self.torch.set_num_threads.assert_called_once_with(2)
        self.chatterbox.prepare_conditionals.assert_called_once_with(str(self.reference), exaggeration=CLONE_EXAGGERATION)
        self.assertEqual(self.render.call_count, 2)

    def test_reference_change_invalidates_audio_and_conditioning(self):
        self.engine.synthesize('Moin', self.reference)
        self.reference.write_bytes(b'new voice reference')
        self.render.return_value = b'new audio'
        self.assertEqual(self.engine.synthesize('Moin', self.reference), b'new audio')
        self.loader.assert_called_once()
        self.assertEqual(self.chatterbox.prepare_conditionals.call_count, 2)
        self.assertEqual(self.render.call_count, 2)

    def test_cache_bounds_and_evicts_least_recently_used_clip(self):
        for index in range(CLIP_CACHE_COUNT):
            self.engine.synthesize(str(index), self.reference)
        self.engine.synthesize('0', self.reference)
        self.engine.synthesize('next', self.reference)
        self.assertEqual(len(self.engine.clips), CLIP_CACHE_COUNT)
        self.assertIn('0', self.engine.clips)
        self.assertNotIn('1', self.engine.clips)
        with patch('engines.CLIP_CACHE_BYTES', 8):
            self.engine.synthesize('bounded', self.reference)
            self.assertEqual(list(self.engine.clips), ['bounded'])
            self.assertLessEqual(self.engine.clip_bytes, 8)
            self.render.return_value = b'audio that exceeds the budget'
            self.engine.synthesize('uncached', self.reference)
            self.assertNotIn('uncached', self.engine.clips)

    def test_warmup_refuses_missing_model(self):
        process = ModelProcess(self.root)
        with self.assertRaises(EngineError) as raised:
            process.request('warm-clone', self.reference)
        self.assertEqual(raised.exception.status, 503)
        self.assertIsNone(process.process)
