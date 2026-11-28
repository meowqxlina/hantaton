import unittest,tempfile,io
from pathlib import Path
from unittest.mock import patch
from docx import Document
from config import ROOT
from references import load_references, preserve_organization_case
from locate import resolve_context_spans
from pipeline import check_document
from export_docx import export_docx
from view import highlight,error_table
from security import validate_file

class RegressionTests(unittest.TestCase):
    def test_ai_context_targets_only_one_occurrence(self):
        text = 'Цитата «акты,протоколы». Просим направить акты,протоколы в архив.'
        error = dict(original='акты,протоколы', suggestion='акты, протоколы', type='punctuation')
        self.assertEqual(resolve_context_spans(text, [error]), [])
        found, = resolve_context_spans(text, [{**error, 'before': 'Просим направить ', 'after': ' в архив.'}])
        self.assertEqual(found['start'], text.rindex(error['original']))

    def test_organization_suggestion_retains_contextual_case(self):
        self.assertEqual(preserve_organization_case('Департаментом культуры', 'Департамент культуры'), 'Департаментом культуры')
        self.assertEqual(preserve_organization_case('Департаментом културы', 'Департамент культуры'), 'Департаментом культуры')

    def test_demo_end_to_end(self):
        text='О проведении мероприятий\n\nПросим направить акты,протоколы и документы по населённому пункту Зайцефа Речка.\n'
        with tempfile.TemporaryDirectory() as d:
            p=Path(d)/'demo.txt'; p.write_bytes(text.encode())
            with patch('pipeline.check_with_llm',side_effect=AssertionError('Нет согласия на API')):
                r=check_document(p,load_references(ROOT/'references'),private=True)
            self.assertEqual(r['text'],text)
            self.assertEqual({e['type'] for e in r['errors']},{'punctuation','toponym'})
            blob,count=export_docx(p,r)
            self.assertEqual(count,len(r['errors']))
            self.assertEqual('\n'.join(p.text for p in Document(io.BytesIO(blob)).paragraphs),text)
            self.assertEqual(highlight(text,r['errors']).count('<mark '),2)
            self.assertIn('Зайцева Речка',error_table(r['errors']))
    def test_table_escape(self):
        e=dict(type='spelling',original='<script>',suggestion='"<img>',reason='<svg>',source='<iframe>',reference='<b>')
        h=error_table([e]); self.assertNotIn('<script>',h); self.assertNotIn('<img>',h); self.assertNotIn('<iframe>',h); self.assertIn('&lt;script&gt;',h)
    def test_size_limit(self):
        with self.assertRaises(ValueError): validate_file('a.txt',b'a'*(10*1024*1024+1))
    def test_ai_pipeline_mock(self):
        with tempfile.TemporaryDirectory() as d:
            p=Path(d)/'a.txt';p.write_text('Провести меропреятия.',encoding='utf-8')
            err=dict(original='меропреятия',suggestion='мероприятия',type='spelling',reason='Опечатка')
            with patch('pipeline.check_with_llm',return_value=[err]) as api:
                r=check_document(p,load_references(ROOT/'references'))
            api.assert_called_once();e=r['errors'][0];self.assertEqual(r['text'][e['start']:e['end']],err['original']);self.assertEqual(r['mode'],'ai')
