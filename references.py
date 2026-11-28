import re, ast
from pathlib import Path
import pandas as pd
from rapidfuzz import process, fuzz
from config import FUZZY_THRESHOLD, CANDIDATE_LIMIT, TOP_MATCHES

WORD_PATTERN = re.compile(r'[А-Яа-яЁёA-Za-z]+(?:[-–—][А-Яа-яЁёA-Za-z]+)*\.?')
ORGANIZATION_FORMS = (
    {'департамент', 'департамента', 'департаменту', 'департаментом', 'департаменте'},
    {'управление', 'управления', 'управлению', 'управлением', 'управлении'},
    {'министерство', 'министерства', 'министерству', 'министерством', 'министерстве'},
    {'комитет', 'комитета', 'комитету', 'комитетом', 'комитете'},
    {'служба', 'службы', 'службе', 'службу', 'службой', 'службою'},
)

def load_references(directory):
    directory=Path(directory); refs={}
    for kind in ('fio','toponym','organization'):
        p=next((directory/f'{kind}{ext}' for ext in ('.csv','.xlsx') if (directory/f'{kind}{ext}').exists()),None)
        if p is None: raise FileNotFoundError(f'Нет справочника {kind}')
        refs[kind]=(pd.read_csv(p) if p.suffix=='.csv' else pd.read_excel(p)).fillna('')
    terms=directory/'terms.py'
    refs['terms']=[]
    if terms.exists():
        # Не исполняем предоставленный Python-файл.
        for node in ast.parse(terms.read_text(encoding='utf-8')).body:
            if isinstance(node,ast.Assign) and any(isinstance(t,ast.Name) and t.id=='TERMS' for t in node.targets):
                refs['terms']=[s.strip() for s in ast.literal_eval(node.value).splitlines() if re.search('[А-Яа-яЁё]',s)]
    return refs

def norm(s): return re.sub(r'\s+',' ',s.casefold().replace('ё','е').replace('–','-').replace('—','-')).strip()


def preserve_organization_case(original, suggestion):
    original_words = original.split(maxsplit=1)
    suggestion_words = suggestion.split(maxsplit=1)
    if len(original_words) != 2 or len(suggestion_words) != 2:
        return suggestion
    left, right = norm(original_words[0]), norm(suggestion_words[0])
    if left == right or not any(left in group and right in group for group in ORGANIZATION_FORMS):
        return suggestion
    return re.sub(r'^\S+', lambda _: original_words[0], suggestion, count=1)

def build_fuzzy_index(refs):
    index={}
    for kind in ('fio','toponym','organization'):
        entries={}
        for row in refs[kind].to_dict('records'):
            for value in [str(row['canonical']),*str(row.get('aliases','')).split(',')]:
                if value.strip(): entries.setdefault(norm(value),[]).append((value.strip(),row))
        index[kind]=entries
    return index

def check_reference(text,refs):
    index=build_fuzzy_index(refs); known={norm(t) for t in refs.get('terms',[])}
    words=list(WORD_PATTERN.finditer(text)); out=[]
    for kind, entries in index.items():
        groups={}
        for key in entries:
            size=len(WORD_PATTERN.findall(key))
            if size: groups.setdefault(size, []).append(key)
        for i,w in enumerate(words):
            if not w.group()[0].isupper(): continue
            for n,choices in groups.items():
                if i+n>len(words): continue
                end=words[i+n-1].end(); original=text[w.start():end]
                if '\n' in original: continue
                key=norm(original)
                if key in known: continue
                matches=process.extract(key,choices,scorer=fuzz.ratio,score_cutoff=FUZZY_THRESHOLD,limit=TOP_MATCHES)
                for match,score,_ in matches:
                    for alias,row in entries[match]:
                        out.append({'span':[w.start(),end],'original':original,'canonical':alias,'type':kind,'score':score,'full_name':row['canonical'],'position':row.get('position',''),'department':row.get('department','')})
    out.sort(key=lambda a:(a['score'],len(a['original'])),reverse=True)
    return out[:CANDIDATE_LIMIT]
