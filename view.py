import html
from config import TYPES
COLORS={'spelling':'#ffc8c8','punctuation':'#ffe3a0','fio':'#c9dcff','position':'#e5d2ff','toponym':'#bcebdc','organization':'#f6c9e5','grammar':'#d5e4f0','unknown_word':'#dce1e8'}
LABELS={**TYPES,'fio':'ФИО','position':'Должность','toponym':'Топоним','organization':'Организация'}
def esc(s): return html.escape(str(s),quote=True)
def highlight(text,errors):
    errors=[e for e in errors if 0<=e['start']<e['end']<=len(text)]
    boundaries=sorted({0,len(text),*(e[k] for e in errors for k in ('start','end'))}); parts=[]
    for a,b in zip(boundaries,boundaries[1:]):
        frag=esc(text[a:b]).replace('\n','&#10;').replace('\r','&#13;'); active=[e for e in errors if e['start']<b and e['end']>a]
        if active:
            tip=' | '.join(f'{LABELS.get(e["type"],"Замечание")}: {e["suggestion"]} — {e["reason"]}' for e in active)
            color=COLORS.get(active[0]['type'],'#ffe3a0')
            frag=f'<mark tabindex="0" class="dt-mark" style="background:{color}" data-tip="{esc(tip)}" title="{esc(tip)}" aria-label="{esc(tip)}">{frag}</mark>'
        parts.append(frag)
    return '<div class="dt-paper">'+''.join(parts)+'</div>'

def legend():
    return '<div class="dt-legend">'+''.join(f'<span><i style="background:{c}"></i>{esc(LABELS[k])}</span>' for k,c in COLORS.items() if k not in {'grammar','unknown_word'})+'</div>'

def error_table(errors):
    """HTML-таблица: пользовательские строки всегда экранируются."""
    headings=('Категория','Исходный фрагмент','Рекомендация','Обоснование','Источник')
    rows=[]
    for e in errors:
        kind=e['type']; color=COLORS.get(kind,'#dce1e8')
        label=f'<span class="dt-category" style="background:{color}">{esc(LABELS.get(kind,kind))}</span>'
        source=esc(e.get('source','—'))
        if e.get('reference'): source+='<br><small>'+esc(e['reference'])+'</small>'
        rows.append('<tr><td>'+label+'</td><td>'+esc(e['original'])+'</td><td><strong>'+esc(e['suggestion'])+'</strong></td><td>'+esc(e['reason'])+'</td><td>'+source+'</td></tr>')
    return '<div class="dt-table-wrap"><table class="dt-table"><thead><tr>'+''.join('<th scope="col">'+h+'</th>' for h in headings)+'</tr></thead><tbody>'+''.join(rows)+'</tbody></table></div>'
