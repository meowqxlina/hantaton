from pathlib import Path
from dataclasses import dataclass
import math
from docx import Document
from docx.oxml.ns import qn
from docx.text.paragraph import Paragraph
import pdfplumber
from config import PAGE_CHARS, MAX_PDF_PAGES

@dataclass
class Extracted:
    text: str
    pages: int
    estimated: bool

def paragraphs(doc):
    # Единый порядок для извлечения, разметки и экспорта, включая таблицы.
    return [Paragraph(p, doc) for p in doc.element.body.iter(qn('w:p')) if not any(a.tag == qn('w:p') for a in p.iterancestors())]

def extract_document(path):
    path = Path(path)
    ext = path.suffix.lower()
    if ext == '.docx':
        doc = Document(path)
        text = '\n'.join(p.text for p in paragraphs(doc))
        raw = doc.part.package.parts
        pages = 0
        for part in raw:
            if str(part.partname) == '/docProps/app.xml':
                from lxml import etree
                vals = etree.fromstring(part.blob).xpath('//*[local-name()="Pages"]/text()')
                if vals and vals[0].isdigit(): pages = int(vals[0])
        return Extracted(text, pages or max(1, math.ceil(len(text)/PAGE_CHARS)), not bool(pages))
    if ext == '.txt':
        data = path.read_bytes()
        try: text = data.decode('utf-8-sig')
        except UnicodeDecodeError: text = data.decode('cp1251')
        return Extracted(text, max(1, math.ceil(len(text)/PAGE_CHARS)), True)
    if ext == '.pdf':
        with pdfplumber.open(path) as pdf:
            if len(pdf.pages)>MAX_PDF_PAGES: raise ValueError("PDF содержит более 40 страниц.")
            text = '\n'.join(p.extract_text() or '' for p in pdf.pages)
            return Extracted(text, len(pdf.pages), False)
    raise ValueError('Неподдерживаемый формат')

def extract_text(path):
    return extract_document(path).text
