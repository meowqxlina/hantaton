import unittest,tempfile
from pathlib import Path
from unittest.mock import patch
from config import ROOT
from references import load_references
from pipeline import check_document
from view import highlight
from security import validate_file,password_ok
class V2Tests(unittest.TestCase):
    def test_private(self):
        with tempfile.TemporaryDirectory() as d:
            p=Path(d)/'demo.txt'; p.write_text('Просим направить акты,протоколы в Зайцефа Речка.',encoding='utf-8')
            with patch('pipeline.check_with_llm',side_effect=AssertionError('API запрещён')):
                r=check_document(p,load_references(ROOT/'references'),private=True)
            self.assertEqual({e['type'] for e in r['errors']},{'punctuation','toponym'})
            for e in r['errors']: self.assertEqual(r['text'][e['start']:e['end']],e['original'])
    def test_escape(self):
        t='<script>alert(1)</script>\n'; e={'start':0,'end':8,'type':'spelling','suggestion':'" onmouseover="bad','reason':'<img>'}
        h=highlight(t,[e]); self.assertNotIn('<script>',h); self.assertIn('&quot;',h); self.assertIn('&#10;',h)
    def test_file(self):
        with self.assertRaises(ValueError): validate_file('a.pdf',b'fake')
        with self.assertRaises(ValueError): validate_file('a.docx',b'fake')
        self.assertEqual(validate_file('a.txt',b'hello'),'.txt')
    def test_password(self):
        self.assertTrue(password_ok('abc','abc')); self.assertFalse(password_ok('','')); self.assertFalse(password_ok('abc','abcd'))
