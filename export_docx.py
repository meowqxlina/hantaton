import json, io
from docx import Document
from docx.oxml.ns import qn
from docx.text.run import Run
from copy import deepcopy
from extract import paragraphs
from config import TYPES

def export_docx(path, result):
    doc=Document(path) if str(path).lower().endswith('.docx') else Document()
    if not str(path).lower().endswith('.docx'):
        for line in result['text'].split('\n'): doc.add_paragraph(line)
    # Удаляем старые эталонные комментарии из копии, не из исходного файла.
    for tag in ('commentRangeStart','commentRangeEnd','commentReference'):
        for node in list(doc.element.iter(qn('w:'+tag))): node.getparent().remove(node)
    if doc.part._comments_part is not None:
        for node in list(doc.comments._comments_elm): doc.comments._comments_elm.remove(node)
    offset=0; exported=0
    for p in paragraphs(doc):
        length=len(p.text); local=[e for e in result['errors'] if offset<=e['start']<e['end']<=offset+length]
        if local:
            cuts={e[k]-offset for e in local for k in ('start','end')}; pos=0; mapped=[]
            for run in list(p.runs):
                s=run.text; end=pos+len(s)
                boundaries=[pos]+sorted(c for c in cuts if pos<c<end)+[end]
                if len(boundaries)>2:
                    # Разрезаем только обычные текстовые runs, сохраняя свойства шрифта.
                    if any(ch.tag not in (qn('w:rPr'),qn('w:t')) for ch in run._r):
                        mapped.append((pos,end,run)); pos=end; continue
                    for a,b in zip(boundaries,boundaries[1:]):
                        node=deepcopy(run._r); run._r.addprevious(node); nr=Run(node,p); nr.text=s[a-pos:b-pos]; mapped.append((a,b,nr))
                    run._r.getparent().remove(run._r)
                else: mapped.append((pos,end,run))
                pos=end
            if pos==length:
                for e in local:
                    a,b=e['start']-offset,e['end']-offset
                    selected=[r for x,y,r in mapped if x>=a and y<=b and x<y]
                    if not selected or ''.join(r.text for r in selected)!=e['original']: continue
                    payload={'class':TYPES[e['type']], 'comment':e['reason'],'replace':e['suggestion'],'block':'reference' if e['type'] in ('fio','position','toponym','organization') else 'language'}
                    doc.add_comment(selected,text=json.dumps(payload,ensure_ascii=False),author='Корректор',initials='К'); exported+=1
        offset+=length+1
    stream=io.BytesIO(); doc.save(stream)
    print(f'[EXPORT] {exported}/{len(result["errors"])} комментариев')
    return stream.getvalue(),exported
