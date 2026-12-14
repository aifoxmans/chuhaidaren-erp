import importlib.util
import tempfile
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location('toggle', 'deploy/reference_processing.py')
toggle = importlib.util.module_from_spec(spec)
spec.loader.exec_module(toggle)


class ToggleTests(unittest.TestCase):
    def test_enable_preserves_unrelated_config_and_profiles(self):
        original = b'JWT_SECRET=fixture-value\nCOMPOSE_PROFILES="metrics"\nREFERENCE_PROCESSING_ENABLED=false\n'
        result = toggle.updated_environment(original, True)
        self.assertIn(b'JWT_SECRET=fixture-value\n', result)
        self.assertIn(b'COMPOSE_PROFILES=metrics,reference-processing\n', result)
        self.assertIn(b'REFERENCE_PROCESSING_ENABLED=true\n', result)
        self.assertEqual(toggle.updated_environment(result, True), result)

    def test_disable_removes_only_reference_profile(self):
        result = toggle.updated_environment(b'COMPOSE_PROFILES=metrics,reference-processing\n', False)
        self.assertIn(b'COMPOSE_PROFILES=metrics\n', result)
        self.assertIn(b'REFERENCE_PROCESSING_ENABLED=false\n', result)

    def test_atomic_update_can_restore_exact_original(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / '.env'
            original = b'JWT_SECRET=fixture-value\r\n'
            path.write_bytes(original)
            toggle.write_atomic(path, toggle.updated_environment(original, True))
            toggle.write_atomic(path, original)
            self.assertEqual(path.read_bytes(), original)
