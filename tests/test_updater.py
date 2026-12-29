import hashlib
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import MagicMock, patch

from cryptography.exceptions import InvalidSignature

import release
import updater


class UpdateTests(unittest.TestCase):
    def test_release_uses_exact_asset_and_numeric_versions(self):
        self.assertLess(updater.version('v.0.6'), updater.version('V1.0.1'))
        self.assertGreater(updater.version('v1.0.10'), updater.version('V1.0.9'))
        tag = 'V2.1.0'
        asset = dict(name='MoyuReader.exe', size=42, digest='sha256:' + 'a' * 64,
                     browser_download_url=f'https://github.com/{updater.REPO}/releases/download/{tag}/MoyuReader.exe')
        with patch('updater.requests.get') as get:
            data = dict(tag_name=tag, assets=[asset])
            get.return_value.__enter__.return_value.json.return_value = data
            self.assertEqual(updater.latest()['tag'], tag)
            asset['browser_download_url'] = 'https://example.org/MoyuReader.exe'
            with self.assertRaises(ValueError):
                updater.latest()
            data['tag_name'] = updater.VERSION
            self.assertIsNone(updater.latest())

    def test_single_file_signature_binds_payload_key_and_version(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(Path, 'home', return_value=Path(folder)):
            old = Path(folder, 'installed.exe')
            new = Path(folder, 'download.exe')
            old.write_bytes(b'old')
            release.sign(old)
            new.write_bytes(b'updated')
            with patch.object(release, 'VERSION', 'V2.0.0'):
                release.sign(new)
            updater.verify(new, 'V2.0.0', old)
            with self.assertRaises(InvalidSignature):
                updater.verify(new, 'V2.0.1', old)
            new.write_bytes(b'X' + new.read_bytes()[1:])
            with self.assertRaises(InvalidSignature):
                updater.verify(new, 'V2.0.0', old)
            Path(folder, 'other').mkdir()
            with patch.object(Path, 'home', return_value=Path(folder, 'other')), patch.object(release, 'VERSION', 'V2.0.0'):
                release.sign(new)
            with self.assertRaises(InvalidSignature):
                updater.verify(new, 'V2.0.0', old)

    def test_download_rejects_changed_content_and_cleans_up(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(sys, 'executable', str(Path(folder, 'reader.exe'))):
            updates = updater.Updates(Path(folder, 'off'), [], MagicMock())
            updates.release = dict(url='https://example.org', size=3, digest=hashlib.sha256(b'abc').hexdigest())
            with patch('updater.requests.get') as get:
                reply = get.return_value.__enter__.return_value
                reply.url = 'https://example.org'
                reply.iter_content.return_value = [b'ab', b'x']
                updates.run(updates.fetch)
                self.assertEqual(updates.status['state'], 'error')
                self.assertFalse(updates.folder.exists())

    @unittest.skipUnless(os.name == 'nt', 'Windows sharing semantics')
    def test_locked_exe_survives_timeout_and_retries_after_release(self):
        with tempfile.TemporaryDirectory() as folder:
            target, new, backup = [Path(folder, name) for name in ('reader.exe', 'new.exe', 'backup.exe')]
            target.write_bytes(b'old')
            new.write_bytes(b'new')
            with target.open('rb'), patch('updater.time.sleep'), self.assertRaises(OSError):
                updater.replace(target, new, backup)
            self.assertEqual(target.read_bytes(), b'old')
            with target.open('rb') as reader, patch('updater.time.sleep', side_effect=lambda _: reader.close()):
                updater.replace(target, new, backup)
            self.assertEqual(backup.read_bytes(), b'old')
            self.assertEqual(target.read_bytes(), b'new')
