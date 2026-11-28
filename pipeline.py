import time,re
from rapidfuzz import fuzz
from extract import extract_document
from references import check_reference,norm
from llm_checker import check_with_llm
from locate import resolve_context_spans
from config import CHUNK_SIZE,MAX_TEXT_CHARS,LOCAL_REF_THRESHOLD,LOCAL_REF_MARGIN

REF_TYPES={'fio','position','toponym','organization'}
def chunks(text):
    start=0
    while start<len(text):
        end=min(len(text),start+CHUNK_SIZE)
        if end<len(text):
            cut=max(text.rfind('\n',start,end),text.rfind('. ',start,end))
            if cut>start: end=cut+1
        yield start,text[start:end]; start=end

def local_errors(text,candidates):
    # Только осторожные правила: отсутствие пробела между словами после запятой.
    out=[]
    for m in re.finditer(r'[А-Яа-яЁё]+,[А-Яа-яЁё]+',text):
        out.append(dict(start=m.start(),end=m.end(),original=m.group(),suggestion=m.group().replace(',',', '),type='punctuation',reason='После запятой между словами нужен пробел.',source='Локальное правило'))
    groups={}
    for raw in candidates:
        c=dict(raw); a,b=c['span']
        if c['original'].endswith('.') and not c['canonical'].endswith('.'):
            c['original']=c['original'][:-1]; b-=1
            c['score']=fuzz.ratio(norm(c['original']),norm(c['canonical']))
        groups.setdefault(((a,b),c['type']),[]).append(c)
    for ((a,b),kind),group in groups.items():
        # Не заменяем ФИО или должности автоматически: возможны однофамильцы и падежи.
        if kind not in {'toponym','organization'}: continue
        unique={}
        for c in group:
            key=norm(c['full_name'])
            if key not in unique or c['score']>unique[key]['score']: unique[key]=c
        ranked=sorted(unique.values(),key=lambda c:c['score'],reverse=True); best=ranked[0]
        if any(norm(c['original'])==norm(c['canonical']) for c in group): continue
        if len(best['original'].split())<2 or best['score']<LOCAL_REF_THRESHOLD: continue
        if len(ranked)>1 and best['score']-ranked[1]['score']<LOCAL_REF_MARGIN: continue
        out.append(dict(start=a,end=b,original=text[a:b],suggestion=best['canonical'],type=kind,reason='Возможное расхождение со справочником. Проверьте контекст и падеж.',source='Региональный справочник',reference=best['full_name']))
    return out

def annotate(e,candidates):
    e={**e,'source':'Языковая модель'}
    if e['type'] in REF_TYPES:
        kind='fio' if e['type']=='position' else e['type']
        matches=[c for c in candidates if c['type']==kind and c['span'][0]<e['end'] and c['span'][1]>e['start'] and norm(e['suggestion'])==norm(c['canonical'])]
        if matches:
            e.update(source='Региональный справочник + ИИ',reference=matches[0]['full_name'])
        else: e['source']='ИИ · требуется сверка'
    return e

def check_document(path,refs,private=False,progress=None):
    t=time.perf_counter(); doc=extract_document(path)
    if not doc.text.strip(): raise ValueError('Текст не обнаружен. Сканированные PDF требуют OCR.')
    if len(doc.text)>MAX_TEXT_CHARS: raise ValueError('Документ превышает 40 000 символов.')
    errors=[]; parts=list(chunks(doc.text))
    for i,(offset,part) in enumerate(parts):
        if progress: progress(i/len(parts),'Сверка со справочниками' if private else 'Сверка и анализ текста')
        candidates=check_reference(part,refs)
        found=local_errors(part,candidates) if private else [annotate(e,candidates) for e in resolve_context_spans(part,check_with_llm(part,candidates))]
        for e in found: errors.append({**e,'start':e['start']+offset,'end':e['end']+offset})
    if progress: progress(1.,'Проверка завершена')
    return {'text':doc.text,'pages':doc.pages,'pages_estimated':doc.estimated,'elapsed':time.perf_counter()-t,'errors':sorted(errors,key=lambda e:(e['start'],e['end'])),'mode':'private' if private else 'ai'}
