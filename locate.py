import re, math
from rapidfuzz import fuzz
from config import LOCATE_THRESHOLD, WINDOW_TOLERANCE


def resolve_context_spans(text, errors):
    """Resolve a suggestion to one exact occurrence in the context the model quoted."""
    result = {}
    for error in errors:
        original = error.get('original', '')
        before, after = error.get('before', ''), error.get('after', '')
        if not original or not isinstance(before, str) or not isinstance(after, str):
            continue
        matches = []
        start = text.find(original)
        while start >= 0 and len(matches) < 2:
            end = start + len(original)
            if text.endswith(before, 0, start) and text.startswith(after, end):
                matches.append((start, end))
            start = text.find(original, start + 1)
        if len(matches) != 1:
            continue
        start, end = matches[0]
        result.setdefault((start, end, error['type'], error['suggestion']), {**error, 'start': start, 'end': end})
    return sorted(result.values(), key=lambda error: (error['start'], error['end']))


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
