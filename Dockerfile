FROM python:3.11-slim

LABEL org.opencontainers.image.title="Finvex Sentinel" \
      org.opencontainers.image.description="контроль AI-агентов в финансовых процессах" \
      org.opencontainers.image.licenses="Apache-2.0"

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    FINVEX_DEMO_HOST=0.0.0.0 \
    FINVEX_DEMO_PORT=8780

WORKDIR /app

COPY pyproject.toml LICENSE NOTICE ./
COPY backend ./backend
COPY scripts/demo_live.py ./scripts/demo_live.py

RUN pip install --no-cache-dir --upgrade pip \
    && pip install --no-cache-dir . \
    && useradd --create-home --shell /usr/sbin/nologin demo

USER demo
EXPOSE 8780

HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --retries=12 \
    CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8780/').read()" || exit 1

CMD ["python", "scripts/demo_live.py", "--port", "8780"]
