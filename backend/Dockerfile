FROM python:3.13-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    DATA_DIR=/data

WORKDIR /app

COPY requirements.txt .
RUN pip install -r requirements.txt \
    && useradd --system --uid 10001 --home-dir /app messenger \
    && mkdir -p /data \
    && chown messenger /data

COPY --chown=root:root *.py ./
COPY --chown=root:root blueprints ./blueprints

USER messenger
VOLUME ["/data"]
EXPOSE 5000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:5000/api/health', timeout=4).status == 200 else 1)"

# Ein Prozess (SQLite, Token-Cache und VAPID-Schlüssel im Speicher), mehrere Threads.
CMD ["gunicorn", "--bind", "0.0.0.0:5000", "--workers", "1", "--worker-class", "gthread", "--threads", "16", \
     "--timeout", "60", "--graceful-timeout", "20", "--access-logfile", "-", "app:create_app()"]
