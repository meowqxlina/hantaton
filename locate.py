import re, math
from rapidfuzz import fuzz
from config import LOCATE_THRESHOLD, WINDOW_TOLERANCE

def resolve_spans(text,errors,all_occurrences=True):
    result=[]; seen=set()
    for e in errors:
        original=e['original']; spans=[]; start=0
        if not original: continue
        while (i:=text.find(original,start))>=0:
            spans.append((i,i+len(original))); start=i+1
            if not all_occurrences: break
        if not spans:
            # Окна по границам слов; ratio дополнительно защищает от совпадения короткой части.
            bounds=sorted({0,len(text),*(m.start() for m in re.finditer(r'\S+',text)),*(m.end() for m in re.finditer(r'\S+',text))})
            low=max(1,math.floor(len(original)*(1-WINDOW_TOLERANCE))); high=math.ceil(len(original)*(1+WINDOW_TOLERANCE)); best=None
            for i,a in enumerate(bounds):
                for b in bounds[i+1:]:
                    if b-a>high: break
                    if b-a<low: continue
                    frag=text[a:b]; score=min(fuzz.partial_ratio(original,frag),fuzz.ratio(original,frag))
                    if score>=LOCATE_THRESHOLD and (best is None or score>best[0]): best=(score,a,b)
            if best: spans=[best[1:]]
        for a,b in spans:
            key=(a,b,e['type'],e['suggestion'])
            if key not in seen:
                seen.add(key); result.append({**e,'start':a,'end':b,'original':text[a:b]})
    return sorted(result,key=lambda e:(e['start'],e['end']))
