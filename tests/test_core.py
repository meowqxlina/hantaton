import sys, unittest, tempfile
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from docx import Document
from extract import extract_text
from locate import resolve_spans
from export_docx import export_docx
from evaluate import gold_errors, match
from references import load_references, check_reference
from config import ROOT
class CoreTests(unittest.TestCase):
    def test_locate(self):
        e={'original':'ошбка','suggestion':'ошибка','type':'spelling','reason':'опечатка'}
        r=resolve_spans('ошбка и ошбка',[e]); self.assertEqual([x['start'] for x in r],[0,8])
    def test_export(self):
        with tempfile.TemporaryDirectory() as d:
            p=Path(d)/'a.docx'; doc=Document(); doc.add_paragraph('Тут ошбка.'); doc.save(p)
            r={'text':extract_text(p),'errors':[{'start':4,'end':9,'original':'ошбка','suggestion':'ошибка','type':'spelling','reason':'опечатка'}]}
            blob,n=export_docx(p,r); q=Path(d)/'b.docx'; q.write_bytes(blob)
            self.assertEqual(n,1); self.assertEqual(extract_text(q),extract_text(p)); self.assertEqual(gold_errors(q)[0]['original'],'ошбка')
    def test_reference(self):
        r=check_reference('Зайцефа Речка',load_references(ROOT/'references')); self.assertTrue(any(c['canonical']=='Зайцева Речка' for c in r))
    def test_matching(self):
        e={'start':0,'end':5,'original':'abcde','type':'spelling'}; self.assertEqual(len(match([e,e],[e])),1)
if __name__=='__main__': unittest.main()
