FROM python:3.11-slim-bookworm

ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /srv/delotext
COPY requirements-core.txt requirements-hosted.txt ./
RUN pip install --no-cache-dir -r requirements-hosted.txt && useradd --uid 1000 --create-home delotext

COPY config.py extract.py llm_checker.py locate.py pipeline.py references.py security.py serve_hosted.py serve_web.py ./
COPY references/ ./references/
COPY public/ ./public/
USER 1000
EXPOSE 7860
CMD ["sh", "-c", "exec gunicorn --workers 1 --threads 4 --timeout 120 --bind 0.0.0.0:${PORT:-7860} 'serve_hosted:create_app()'"]
