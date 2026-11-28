"""Serve the browser app and its optional same-origin AI endpoint."""

import argparse
import base64
import binascii
import getpass
import hmac
import json
import logging
import os
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

from config import MAX_TEXT_CHARS, ROOT
from llm_checker import check_with_llm
from locate import resolve_context_spans
from pipeline import annotate, chunks
from references import check_reference, load_references
from security import setting

LOG = logging.getLogger(__name__)
AI_QUEUE = threading.Lock()
SOURCES = {
    'fio': 'Справочник ФИО',
    'position': 'Справочник ФИО и должностей',
    'toponym': 'Справочник топонимов',
    'organization': 'Справочник организаций',
}


def review_text(text, refs):
    errors = []
    offsets = [0]
    for char in text:
        offsets.append(offsets[-1] + (2 if ord(char) > 0xFFFF else 1))
    # Hold the lock across all chunks and retries. The existing client enforces the request interval.
    with AI_QUEUE:
        for offset, part in chunks(text):
            candidates = check_reference(part, refs)
            for found in resolve_context_spans(part, check_with_llm(part, candidates)):
                error = annotate(found, candidates)
                if error.get('reference'):
                    error['source'] = f"Языковая модель + {SOURCES[error['type']]}"
                errors.append({**error, 'start': offsets[error['start'] + offset], 'end': offsets[error['end'] + offset]})
    return sorted(errors, key=lambda error: (error['start'], error['end']))


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, request, client_address, server):
        super().__init__(request, client_address, server, directory=str(ROOT / 'public'))

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Referrer-Policy', 'no-referrer')
        super().end_headers()

    def authorized(self):
        if not self.server.password:
            return True
        scheme, _, value = self.headers.get('Authorization', '').partition(' ')
        if scheme.lower() == 'basic':
            try:
                user, _, password = base64.b64decode(value, validate=True).partition(b':')
                if user == b'delotext' and hmac.compare_digest(password, self.server.password):
                    return True
            except (binascii.Error, ValueError):
                pass
        self.send_response(401)
        self.send_header('WWW-Authenticate', 'Basic realm="Delotext", charset="UTF-8"')
        self.send_header('Content-Length', '0')
        self.end_headers()
        return False

    def json_response(self, status, data):
        body = json.dumps(data, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_HEAD(self):
        if self.authorized():
            super().do_HEAD()

    def do_GET(self):
        if not self.authorized():
            return
        if urlsplit(self.path).path == '/api/status':
            self.json_response(200, {'available': self.server.refs is not None})
        else:
            super().do_GET()

    def do_POST(self):
        if not self.authorized():
            return
        if urlsplit(self.path).path != '/api/review' or self.server.refs is None:
            self.json_response(404, {'error': 'Проверка с ИИ недоступна.'})
            return
        if self.headers.get('Origin') not in self.server.origins:
            self.json_response(403, {'error': 'Запрос с другого сайта отклонён.'})
            return
        try:
            length = int(self.headers.get('Content-Length', '0'))
            if self.headers.get_content_type() != 'application/json' or not 0 < length <= MAX_TEXT_CHARS * 6 + 100:
                raise ValueError
            text = json.loads(self.rfile.read(length))['text']
            if not isinstance(text, str) or not text.strip() or len(text) > MAX_TEXT_CHARS:
                raise ValueError
        except (KeyError, TypeError, ValueError):
            self.json_response(400, {'error': 'Запрос должен содержать текст до 40 000 символов.'})
            return
        try:
            errors = review_text(text, self.server.refs)
        except Exception as error:
            LOG.warning('AI review failed: %s', type(error).__name__)
            self.json_response(502, {'error': 'Проверка через ИИ не выполнена.'})
            return
        self.json_response(200, {'errors': errors})

    def log_message(self, format, *args):
        # Do not store request paths, headers, document content or user credentials.
        return


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port', type=int, default=8000)
    parser.add_argument('--require-ai', action='store_true', help='Запросить ключ при необходимости и запустить приложение с ИИ.')
    args = parser.parse_args()
    if args.require_ai and not setting('LLM_API_KEY'):
        key = getpass.getpass('Ключ LiteRouter (ввод скрыт): ').strip()
        if not key:
            parser.exit(2, 'Ключ LiteRouter не введён.\n')
        os.environ['LLM_API_KEY'] = key
    password = setting('APP_PASSWORD').encode()
    refs = load_references(ROOT / 'references') if setting('LLM_API_KEY') else None
    with ThreadingHTTPServer(('127.0.0.1', args.port), Handler) as server:
        server.password = password
        server.refs = refs
        server.origins = {f'http://{host}:{server.server_port}' for host in ('127.0.0.1', 'localhost')}
        codespace = os.environ.get('CODESPACE_NAME')
        domain = os.environ.get('GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN')
        if codespace and domain:
            server.origins.add(f'https://{codespace}-{server.server_port}.{domain}')
        print(f'ДелоТекст: http://127.0.0.1:{server.server_port}/', flush=True)
        server.serve_forever()


if __name__ == '__main__':
    main()
