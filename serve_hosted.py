"""Same-origin deployment of the browser interface and AI API."""

import logging
import os

from flask import Flask, Response, abort, jsonify, request, send_from_directory

from config import MAX_TEXT_CHARS, ROOT
from references import load_references
from serve_web import review_text

LOG = logging.getLogger(__name__)


def create_app():
    if not os.environ.get('LLM_API_KEY'):
        raise RuntimeError('Set LLM_API_KEY as a hosting secret.')
    expected_origin = os.environ.get('DELOTEXT_ORIGIN', '')
    if not expected_origin.startswith('https://'):
        raise RuntimeError('Set the public HTTPS origin in DELOTEXT_ORIGIN.')
    pages_origin = os.environ.get('DELOTEXT_PAGES_ORIGIN', '')
    if pages_origin and not pages_origin.startswith('https://'):
        raise RuntimeError('Set DELOTEXT_PAGES_ORIGIN to the HTTPS origin of GitHub Pages.')
    trusted_origins = {origin for origin in (expected_origin, pages_origin) if origin}
    refs = load_references(ROOT / 'references')
    app = Flask(__name__, static_folder=None)
    app.config['MAX_CONTENT_LENGTH'] = MAX_TEXT_CHARS * 6 + 100

    @app.after_request
    def protect(response):
        response.headers['Cache-Control'] = 'no-store'
        response.headers['X-Content-Type-Options'] = 'nosniff'
        response.headers['Referrer-Policy'] = 'no-referrer'
        response.headers['Strict-Transport-Security'] = 'max-age=31536000'
        response.headers['Content-Security-Policy'] = "frame-ancestors 'self'"
        if request.path in {'/api/status', '/api/review'}:
            response.vary.add('Origin')
            origin = request.headers.get('Origin')
            if origin in trusted_origins:
                response.headers['Access-Control-Allow-Origin'] = origin
        return response

    @app.get('/healthz')
    def health():
        return 'OK'

    @app.get('/api/status')
    def status():
        return jsonify(available=True)

    @app.post('/api/review', provide_automatic_options=False)
    def review():
        if request.headers.get('Origin') not in trusted_origins:
            abort(403)
        data = request.get_json()
        text = data.get('text') if isinstance(data, dict) else None
        if not isinstance(text, str) or not text.strip() or len(text) > MAX_TEXT_CHARS:
            return jsonify(error='Запрос должен содержать текст до 40 000 символов.'), 400
        try:
            return jsonify(errors=review_text(text, refs))
        except Exception as error:
            LOG.warning('AI review failed: %s', type(error).__name__)
            return jsonify(error='Проверка через ИИ не выполнена.'), 502

    @app.route('/api/review', methods=['OPTIONS'])
    def review_preflight():
        if (request.headers.get('Origin') not in trusted_origins
                or request.headers.get('Access-Control-Request-Method') != 'POST'):
            abort(403)
        return Response(status=204, headers={
            'Access-Control-Allow-Methods': 'POST',
            'Access-Control-Allow-Headers': 'Content-Type',
        })

    @app.get('/')
    @app.get('/<path:name>')
    def files(name='index.html'):
        if any(part.startswith('.') for part in name.split('/')):
            abort(404)
        return send_from_directory(ROOT / 'public', name)

    return app
