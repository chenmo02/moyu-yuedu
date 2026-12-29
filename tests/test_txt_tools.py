import codecs
import json
from email.message import Message
from io import BytesIO
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import txt_tools


class TxtTests(unittest.TestCase):
    def test_download_uses_user_selected_path_and_creates_file_only_after_completion(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / '自选文件名.txt'
            files = txt_tools.TxtFiles()
            with patch.object(txt_tools, 'choose_txt_file', return_value=str(path)) as picker:
                selected = files.select_save('小说.txt')
            picker.assert_called_once_with(save_name='小说.txt')
            self.assertEqual(selected['path'], str(path.resolve()))
            self.assertFalse(path.exists())
            files.save(selected['token'], '第一章\n正文')
            self.assertEqual(path.read_bytes(), codecs.BOM_UTF8 + '第一章\n正文'.encode('utf-8'))
            files.release(selected['token'])
            self.assertEqual(files.files, {})

    def test_cancelling_save_picker_does_not_create_file_permission(self):
        files = txt_tools.TxtFiles()
        with patch.object(txt_tools, 'choose_txt_file', return_value=None):
            self.assertEqual(files.select_save('小说.txt'), {'cancelled': True})
        self.assertEqual(files.files, {})

    def test_file_created_after_destination_selection_is_never_overwritten(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'book.txt'
            files = txt_tools.TxtFiles()
            with patch.object(txt_tools, 'choose_txt_file', return_value=str(path)):
                selected = files.select_save('book.txt')
            path.write_bytes(b'new external file')
            with self.assertRaises(FileExistsError):
                files.save(selected['token'], 'downloaded novel')
            self.assertEqual(path.read_bytes(), b'new external file')

    def test_both_launchers_expose_destination_picker_and_save_api(self):
        import app
        import server
        with tempfile.TemporaryDirectory() as folder:
            for handler in [app.Handler, server.Handler]:
                files = txt_tools.TxtFiles()
                path = Path(folder) / (handler.__module__ + '.txt')
                request = object.__new__(handler)
                request.headers = Message()
                request.headers['Host'] = 'localhost:8765'
                request.headers['Origin'] = 'http://localhost:8765'
                request.headers['Content-Type'] = 'application/json'
                responses = []
                request._send = request._send_bytes = lambda *args: responses.append(args)
                def post(action, value):
                    body = json.dumps(value).encode()
                    request.path = '/__txt/' + action
                    del request.headers['Content-Length']
                    request.headers['Content-Length'] = str(len(body))
                    request.rfile = BytesIO(body)
                    request.do_POST()
                    self.assertEqual(responses[-1][2], 200)
                    return json.loads(responses[-1][0])
                with patch.object(txt_tools, 'TXT_FILES', files), patch.object(txt_tools, 'choose_txt_file', return_value=str(path)):
                    selected = post('select-save', {'name': '小说.txt'})
                    self.assertFalse(path.exists())
                    post('save', {'token': selected['token'], 'text': '下载的正文'})
                    post('release', {'token': selected['token']})
                self.assertEqual(path.read_text(encoding='utf-8-sig'), '下载的正文')
                self.assertEqual(files.files, {})

    def test_round_trip_preserves_encoding_bom_and_mixed_newlines(self):
        before = '第一章\r\n张三说：你好\n张三告别\r\n'
        after = before.replace('张三', '李四')
        for encoding, bom in [('utf-8', b''), ('utf-8', codecs.BOM_UTF8),
                              ('gb18030', b''), ('utf-16-le', codecs.BOM_UTF16_LE),
                              ('utf-16-be', codecs.BOM_UTF16_BE)]:
            with self.subTest(encoding=encoding, bom=bom), tempfile.TemporaryDirectory() as folder:
                path = Path(folder) / '小说.txt'
                path.write_bytes(bom + before.encode(encoding))
                files = txt_tools.TxtFiles()
                with patch.object(txt_tools, 'choose_txt_file', return_value=str(path)):
                    opened = files.open()
                self.assertEqual(opened['text'], before)
                files.save(opened['token'], after)
                self.assertEqual(path.read_bytes(), bom + after.encode(encoding))
                files.save(opened['token'], after + '继续')
                self.assertEqual(path.read_bytes(), bom + (after + '继续').encode(encoding))

    def test_external_changes_are_never_overwritten(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'book.txt'
            path.write_bytes(b'original')
            files = txt_tools.TxtFiles()
            with patch.object(txt_tools, 'choose_txt_file', return_value=str(path)):
                opened = files.open()
            path.write_bytes(b'edited outside')
            with self.assertRaises(FileExistsError):
                files.save(opened['token'], 'replacement')
            self.assertEqual(path.read_bytes(), b'edited outside')

    def test_failed_save_leaves_original_and_cleans_temporary_file(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'book.txt'
            path.write_bytes(b'original')
            files = txt_tools.TxtFiles()
            with patch.object(txt_tools, 'choose_txt_file', return_value=str(path)):
                opened = files.open()
            with patch.object(txt_tools.os, 'replace', side_effect=PermissionError), self.assertRaises(PermissionError):
                files.save(opened['token'], 'replacement')
            self.assertEqual(path.read_bytes(), b'original')
            self.assertEqual(list(Path(folder).iterdir()), [path])

    def test_only_selected_files_can_be_written_and_cancellation_is_empty(self):
        files = txt_tools.TxtFiles()
        with patch.object(txt_tools, 'choose_txt_file', return_value=None):
            self.assertEqual(files.open(), {'cancelled': True})
        self.assertEqual(files.files, {})
        for token in [None, '../arbitrary.txt', '/tmp/book.txt']:
            with self.assertRaises(ValueError):
                files.save(token, 'replacement')

    def test_empty_replacement_can_save_an_empty_file(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'book.txt'
            path.write_bytes(b'contents')
            files = txt_tools.TxtFiles()
            with patch.object(txt_tools, 'choose_txt_file', return_value=str(path)):
                opened = files.open()
            files.save(opened['token'], '')
            self.assertEqual(path.read_bytes(), b'')

    def test_cross_origin_requests_cannot_open_native_picker(self):
        headers = Message()
        headers['Origin'] = 'https://other.example'
        headers['Host'] = 'localhost:8765'
        request = SimpleNamespace(path='/__txt/open', headers=headers, rfile=BytesIO(b'{}'))
        responses = []
        with patch.object(txt_tools.TXT_FILES, 'open') as picker:
            self.assertTrue(txt_tools.handle_txt_request(request, lambda *args: responses.append(args)))
            picker.assert_not_called()
        self.assertEqual(responses[0][2], 403)


if __name__ == '__main__':
    unittest.main()
