"""Ограничения входных файлов и конфигурация доступа."""
import os, io, zipfile, hmac
from pathlib import Path
from config import MAX_UPLOAD_BYTES, MAX_UNPACKED_BYTES, MAX_ZIP_ENTRIES

def setting(name, default=''):
    if os.getenv(name): return os.environ[name]
    try:
        import streamlit as st
        return str(st.secrets.get(name, default))
    except Exception:
        return default

def password_ok(value, expected):
    return bool(expected) and hmac.compare_digest(value.encode(), expected.encode())

def validate_file(name, data):
    ext=Path(name).suffix.lower()
    if ext not in {'.docx','.pdf','.txt'}: raise ValueError('Неподдерживаемый формат файла.')
    if not data or len(data)>MAX_UPLOAD_BYTES: raise ValueError('Файл пуст или превышает 10 МБ.')
    if ext=='.pdf' and not data.startswith(b'%PDF-'): raise ValueError('Некорректный PDF.')
    if ext=='.docx':
        try:
            with zipfile.ZipFile(io.BytesIO(data)) as z:
                entries=z.infolist()
                if len(entries)>MAX_ZIP_ENTRIES or sum(i.file_size for i in entries)>MAX_UNPACKED_BYTES:
                    raise ValueError('Слишком большой внутренний объём DOCX.')
                if not {'[Content_Types].xml','word/document.xml'}<=set(z.namelist()): raise ValueError('Некорректный DOCX.')
                if any(i.flag_bits & 1 for i in entries): raise ValueError('Зашифрованные архивы не поддерживаются.')
                if any('vbaproject' in i.filename.lower() or i.filename.lower().startswith('word/embeddings/') for i in entries): raise ValueError('Документы с макросами и вложенными объектами не поддерживаются.')
        except zipfile.BadZipFile as exc: raise ValueError('Повреждённый DOCX.') from exc
    if ext=='.txt' and b'\x00' in data: raise ValueError('Ожидается текстовый файл UTF-8 или Windows-1251.')
    return ext
