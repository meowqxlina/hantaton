import json,tempfile,uuid,time,os,hashlib
from pathlib import Path
import streamlit as st
from config import ROOT,MAX_HISTORY,MAX_UPLOAD_BYTES
from references import load_references
from pipeline import check_document,REF_TYPES
from export_docx import export_docx
from security import setting,password_ok,validate_file
from view import highlight,legend,LABELS,esc

st.set_page_config(page_title='ДелоТекст',page_icon='📄',layout='wide',initial_sidebar_state='auto')
st.html('<style>'+ (ROOT/'style.css').read_text(encoding='utf-8')+'</style>')
@st.cache_resource
def refs(): return load_references(ROOT/'references')

def reset(logout=False):
    for key in list(st.session_state):
        if logout or key!='authorized': del st.session_state[key]

def new_chat():
    current=st.session_state.get('current')
    if current and current['id'] not in st.session_state.get('history',{}):
        st.session_state.pop('filter_'+current['id'],None)
    for key in list(st.session_state):
        if key.startswith(('upload_','consent_')) and key!='upload_id':
            del st.session_state[key]
    st.session_state['current']=None
    st.session_state['upload_id']=uuid.uuid4().hex

def hero():
    st.markdown('''<div class="dt-hero"><div class="dt-brand"><div class="dt-logo"><svg viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="1.7"><path d="M5 3h9l5 5v13H5zM14 3v5h5M8 14l3 3 5-6"/></svg></div><div><h1>ДелоТекст</h1><p>ИИ-помощник для проверки правописания в официальной деловой переписке</p></div></div></div>''',unsafe_allow_html=True)

# На публичном сервере без настроенного пароля приложение закрыто.
password=setting('APP_PASSWORD')
local=os.getenv('DELOTEXT_LOCAL')=='1'
if not local and not password:
    hero(); st.warning('Доступ закрыт. Администратору необходимо настроить APP_PASSWORD.'); st.stop()
if password and not st.session_state.get('authorized'):
    hero()
    with st.form('login',clear_on_submit=True):
        value=st.text_input('Пароль доступа',type='password')
        if st.form_submit_button('Войти',type='primary'):
            if password_ok(value,password): st.session_state['authorized']=True; st.rerun()
            else: time.sleep(1); st.error('Неверный пароль.')
    st.stop()

for key,default in [('history',{}),('current',None),('upload_id',uuid.uuid4().hex)]:
    if key not in st.session_state: st.session_state[key]=default
with st.sidebar:
    st.subheader('ДелоТекст')
    st.button('Новая проверка',icon=':material/add:',use_container_width=True,on_click=new_chat)
    st.caption('Сохранённые проверки · текущий сеанс')
    history=st.session_state.history
    if not history: st.caption('История пока пуста')
    for ident,entry in reversed(list(history.items())):
        a,b=st.columns([5,1]);
        if a.button(entry['name'],key='open_'+ident,use_container_width=True,help='Открыть сохранённую проверку'):
            st.session_state.current=entry; st.rerun()
        if b.button('×',key='del_'+ident,help='Удалить проверку'):
            del history[ident]
            st.session_state.pop('filter_'+ident,None)
            if st.session_state.current and st.session_state.current['id']==ident: new_chat()
            st.rerun()
    st.divider()
    st.caption('История хранится только в памяти текущего сеанса. Скачайте отчёт для постоянного хранения.')
    if st.button('Очистить сеанс',icon=':material/delete_sweep:',use_container_width=True): reset(); st.rerun()
    if password and st.button('Выйти',icon=':material/logout:',use_container_width=True): reset(True); st.rerun()
hero()
with st.expander('Безопасность и режимы проверки',icon=':material/shield:'):
    st.write('В режиме без внешнего ИИ текст обрабатывается на сервере приложения и не передаётся LiteRouter. В режиме ИИ текст отправляется внешнему поставщику. Не загружайте реальные закрытые документы в облачную демоверсию.')
    st.caption('Файлы не записываются в постоянное хранилище приложения. Временная копия удаляется после проверки. Пароль — общий доступ к демоверсии, а не персональная учётная запись.')
with st.container(border=True):
    st.subheader('Проверка документа',anchor=False)
    mode=st.radio('Режим', ['Без внешнего ИИ','Расширенная проверка ИИ'],horizontal=True,help='Без внешнего ИИ доступны ограниченные правила и поиск возможных расхождений со справочниками.')
    private=mode=='Без внешнего ИИ'
    st.caption('Ограниченная проверка: справочники топонимов и организаций, отдельные правила пунктуации.' if private else 'Орфография, пунктуация, ФИО, должности, топонимы и организации.')
    file=st.file_uploader('Выберите документ · DOCX, PDF, TXT · до 10 МБ',type=['docx','pdf','txt'],key='upload_'+st.session_state.upload_id)
    valid_file=file is not None and 0<file.size<=MAX_UPLOAD_BYTES
    if file is not None and not valid_file: st.error('Файл пуст или превышает 10 МБ.')
    file_digest=hashlib.sha256(file.getbuffer()).hexdigest() if valid_file else 'none'
    consent=private or st.checkbox('Разрешаю передачу текста внешнему ИИ. Документ не содержит закрытых сведений.',key='consent_'+st.session_state.upload_id+'_'+file_digest,disabled=not valid_file)
    a,b=st.columns([2,1]); run=a.button('Проверить документ',icon=':material/fact_check:',type='primary',disabled=not valid_file or not consent,use_container_width=True)
    demo=b.button('Тестовое письмо',icon=':material/description:',help='Проверить встроенный обезличенный пример без API',use_container_width=True)
    if not demo and not private and not consent:
        st.caption('Для проверки с ИИ подтвердите разрешение на передачу текста. Тестовое письмо доступно без согласия и API.')
    if run or demo:
        previous=st.session_state.current
        name='Тестовое письмо.txt' if demo else Path(file.name).name
        data=('О проведении мероприятий\n\nПросим направить акты,протоколы и документы по населённому пункту Зайцефа Речка.\n').encode() if demo else file.getvalue()
        progress=st.progress(0,text='Подготовка документа')
        try:
            ext=validate_file(name,data)
            with tempfile.TemporaryDirectory() as d:
                path=Path(d)/('input'+ext); path.write_bytes(data)
                result=check_document(path,refs(),private=private or demo,progress=lambda p,t:progress.progress(p,text=t))
                # Сбой экспорта не должен уничтожать готовый анализ.
                blob,count=None,0
                fallback_used=False
                try:
                    blob,count=export_docx(path,result)
                except Exception as exc:
                    print('[EXPORT]',type(exc).__name__)
                    try:
                        # Резервная текстовая копия с комментариями.
                        fallback_used=True
                        fallback=Path(d)/'review.txt'
                        fallback.write_text(result['text'],encoding='utf-8')
                        blob,count=export_docx(fallback,result)
                    except Exception as fallback_exc:
                        print('[EXPORT FALLBACK]',type(fallback_exc).__name__)
            result['word_layout_preserved']=ext=='.docx' and blob is not None and not fallback_used
            if previous and previous['id'] not in st.session_state.history:
                st.session_state.pop('filter_'+previous['id'],None)
            st.session_state.current={'id':uuid.uuid4().hex,'name':name,'result':result,'blob':blob,'count':count}
            progress.empty(); st.success('Проверка завершена',icon=':material/check_circle:')
        except Exception as exc:
            progress.empty(); print('[APP]',type(exc).__name__)
            if isinstance(exc,ValueError): st.error('Не удалось обработать файл. Проверьте формат, размер и наличие текста. Для сканов PDF требуется OCR.')
            else: st.error('Проверка не завершена. Проверьте настройки API, лимиты и подключение. Попробуйте режим без внешнего ИИ.')
            if previous: st.info('Ниже сохранён результат предыдущей успешной проверки.')
entry=st.session_state.current
if entry:
    r=entry['result']; errors=r['errors']; name=entry['name']; ident=entry['id']
    st.subheader(name,anchor=False)
    st.caption('Режим: '+('без внешнего ИИ · ограниченная проверка' if r['mode']=='private' else 'расширенная проверка ИИ'))
    a,b,c,d=st.columns(4); a.metric('Замечания',len(errors)); b.metric('Справочники',sum(e['type'] in REF_TYPES for e in errors)); c.metric('Страницы'+(' ≈' if r['pages_estimated'] else ''),r['pages']); d.metric('Время',f'{r["elapsed"]:.1f} с')
    if ident not in st.session_state.history:
        if st.button('Сохранить в историю',icon=':material/bookmark_add:'):
            if len(st.session_state.history)>=MAX_HISTORY: st.warning('История заполнена. Удалите одну из проверок.')
            else: st.session_state.history[ident]=entry; st.rerun()
    else: st.caption('Проверка сохранена в истории текущего сеанса')
    t1,t2,t3=st.tabs(['Документ','Таблица замечаний','Паспорт качества'])
    with t1:
        st.caption('Наведите курсор на выделенный фрагмент или выберите его клавишей Tab.')
        st.html(legend())
        kinds=list(dict.fromkeys(e['type'] for e in errors))
        selected=st.multiselect('Показать категории',kinds,default=kinds,format_func=lambda k:LABELS.get(k,k),key='filter_'+ident)
        st.html(highlight(r['text'],[e for e in errors if e['type'] in selected]))
        st.caption('Текстовое представление; исходная вёрстка документа не воспроизводится.')
    with t2:
        if errors:
            from view import error_table
            st.html(error_table(errors))
        else: st.info('В рамках выбранного режима замечания не обнаружены.')
    with t3:
        st.markdown('**Приоритет проверки**')
        if any(e['type'] in REF_TYPES for e in errors): st.warning('Сначала проверьте официальные наименования и реквизиты.')
        elif errors: st.info('Проверьте языковые замечания перед отправкой.')
        else: st.info('Замечания не обнаружены. Это не гарантирует отсутствие ошибок.')
        for k in LABELS:
            n=sum(e['type']==k for e in errors)
            if k in ('grammar','unknown_word') and not n: continue
            st.progress(n/max(1,len(errors)),text=f'{LABELS[k]}: {n}')
        st.caption('Паспорт отражает найденные замечания, а не вероятность безошибочности документа.')
    if entry['blob'] is None: st.warning('Не удалось сформировать Word. Результаты проверки доступны в JSON.')
    elif not r.get('word_layout_preserved',False) and name.lower().endswith('.docx'): st.warning('Word сформирован как текстовая копия: исходная вёрстка не сохранена.')
    if entry['count']!=len(errors): st.warning(f'В Word перенесено {entry["count"]} из {len(errors)} замечаний. Полный список — в JSON.')
    a,b=st.columns(2)
    a.download_button('Скачать отчёт JSON',json.dumps(r,ensure_ascii=False,indent=2),file_name=Path(name).stem+'_report.json',mime='application/json',icon=':material/download:',use_container_width=True)
    b.download_button('Скачать Word с комментариями',entry['blob'] or b'',disabled=entry['blob'] is None,file_name=Path(name).stem+'_review.docx',mime='application/vnd.openxmlformats-officedocument.wordprocessingml.document',icon=':material/download:',use_container_width=True)

