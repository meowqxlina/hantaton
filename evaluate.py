import argparse,json,statistics,collections,zipfile
from pathlib import Path
from lxml import etree
from docx import Document
from docx.oxml.ns import qn
from extract import paragraphs
from pipeline import check_document
from references import load_references
from config import TYPES,IOU_THRESHOLD,ROOT
from export_docx import export_docx

def gold_errors(path):
    doc=Document(path); mapping={v:k for k,v in TYPES.items()}; comments={}
    with zipfile.ZipFile(path) as z:
        if 'word/comments.xml' not in z.namelist(): return []
        root=etree.fromstring(z.read('word/comments.xml'))
        for c in root.iter(qn('w:comment')):
            try: comments[c.get(qn('w:id'))]=json.loads(''.join(t.text or '' for t in c.iter(qn('w:t'))))
            except ValueError: continue
    starts={}; ends={}; offset=0; text='\n'.join(p.text for p in paragraphs(doc))
    for p in paragraphs(doc):
        pos=offset
        for node in p._p.iter():
            if node.tag==qn('w:commentRangeStart'): starts[node.get(qn('w:id'))]=pos
            elif node.tag==qn('w:commentRangeEnd'): ends[node.get(qn('w:id'))]=pos
            elif node.tag==qn('w:t'): pos+=len(node.text or '')
            elif node.tag in (qn('w:tab'),qn('w:br'),qn('w:cr')): pos+=1
        offset+=len(p.text)+1
    return [{'start':a,'end':ends[i],'original':text[a:ends[i]],'suggestion':comments[i].get('replace',''),'type':mapping.get(comments[i].get('class'),'other')} for i,a in starts.items() if i in ends and i in comments and ends[i]>=a]

def match(pred,gold):
    edges=[]
    for i,p in enumerate(pred):
        for j,g in enumerate(gold):
            inter=max(0,min(p['end'],g['end'])-max(p['start'],g['start'])); union=max(p['end'],g['end'])-min(p['start'],g['start']); iou=inter/union if union else 0
            if iou>=IOU_THRESHOLD or (inter>0 and p['original']==g['original']): edges.append((iou,p['type']==g['type'],i,j))
    # Максимальное паросочетание, чтобы одна ошибка не считалась дважды.
    adj=collections.defaultdict(list)
    for _,_,i,j in sorted(edges,reverse=True): adj[i].append(j)
    assigned={}
    def augment(i,seen):
        for j in adj[i]:
            if j in seen: continue
            seen.add(j)
            if j not in assigned or augment(assigned[j],seen): assigned[j]=i; return True
        return False
    for i in range(len(pred)): augment(i,set())
    return [(i,j) for j,i in assigned.items()]

def eval_on_dataset(dataset_dir,references_dir,limit=None,runs=3,output=ROOT/'evaluation'):
    refs=load_references(references_dir); files=sorted(Path(dataset_dir).rglob('*.docx')); files=files[:limit] if limit else files
    if not files: raise ValueError('Датасет пуст')
    output=Path(output); output.mkdir(parents=True,exist_ok=True); metrics=[]; times=[]
    for run in range(runs):
        tp=fp=fn=0; confusion=collections.Counter(); failures=[]; examples=[]
        for path in files:
            rel=path.relative_to(dataset_dir); gold=gold_errors(path)
            try:
                result=check_document(path,refs); pred=result['errors']; times.append(result['elapsed']/max(1,result['pages']))
                dest=output/f'pass_{run+1}'/'preds'/rel; dest.parent.mkdir(parents=True,exist_ok=True); dest.write_bytes(export_docx(path,result)[0])
            except Exception as exc:
                print(f'[EVAL] {rel}: {exc}'); failures.append(str(rel)); pred=[]
            pairs=match(pred,gold); pi={i for i,j in pairs}; gi={j for i,j in pairs}; tp+=len(pairs); fp+=len(pred)-len(pi); fn+=len(gold)-len(gi)
            for i,j in pairs: confusion[(gold[j]['type'],pred[i]['type'])]+=1
            for i,p in enumerate(pred):
                if i not in pi: confusion[('NONE',p['type'])]+=1; examples.append({'file':str(rel),'kind':'FP',**p})
            for j,g in enumerate(gold):
                if j not in gi: confusion[(g['type'],'NONE')]+=1; examples.append({'file':str(rel),'kind':'FN',**g})
        precision=tp/(tp+fp) if tp+fp else 0; recall=tp/(tp+fn) if tp+fn else 0
        m={'precision':precision,'recall':recall,'f1':2*precision*recall/(precision+recall) if precision+recall else 0,'tp':tp,'fp':fp,'fn':fn,'failed':failures,'confusion':{' → '.join(k):v for k,v in confusion.items()}}; metrics.append(m)
        (output/f'errors_{run+1}.json').write_text(json.dumps(examples,ensure_ascii=False,indent=2),encoding='utf-8'); print('[EVAL]',json.dumps(m,ensure_ascii=False)); print('[EVAL] Примеры FP/FN:',examples[:5])
        folder=output/f'pass_{run+1}'/'preds'
        if folder.exists():
            with zipfile.ZipFile(output/f'preds_{run+1}.zip','w',zipfile.ZIP_DEFLATED) as z:
                for p in folder.rglob('*.docx'): z.write(p,p.relative_to(folder))
    summary={k:statistics.mean(m[k] for m in metrics) for k in ('precision','recall','f1')}; summary['median_seconds_per_page']=statistics.median(times) if times else None; summary['runs']=metrics; (output/'metrics.json').write_text(json.dumps(summary,ensure_ascii=False,indent=2),encoding='utf-8'); return summary
if __name__=='__main__':
    p=argparse.ArgumentParser(); p.add_argument('--dataset',type=Path,default=ROOT/'dataset'); p.add_argument('--references',type=Path,default=ROOT/'references'); p.add_argument('--limit',type=int); p.add_argument('--runs',type=int,default=3); a=p.parse_args(); print(json.dumps(eval_on_dataset(a.dataset,a.references,a.limit,a.runs),ensure_ascii=False,indent=2))
