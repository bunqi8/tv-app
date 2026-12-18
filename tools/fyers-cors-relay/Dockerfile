FROM python:3.11-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

WORKDIR /app

RUN useradd -m -u 1000 relay \
    && pip install --no-cache-dir fastapi==0.115.6 uvicorn==0.34.0 httpx==0.28.1

COPY --chown=relay:relay app.py /app/app.py

USER relay

EXPOSE 7860

CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "7860", "--no-access-log", "--log-level", "critical", "--proxy-headers"]
