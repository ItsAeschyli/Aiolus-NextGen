# Reproducible offline container for Aiolus M3 ERA5 Climatology Pipeline
# Uses Python 3.11 standard library only (zero external runtime dependencies).

FROM python:3.11-slim-bookworm

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

WORKDIR /app/pipelines/era5

COPY build_era5.py ./

VOLUME ["/app/data/generated/boundaries", "/app/data/generated/era5"]

ENTRYPOINT ["python3", "build_era5.py"]
CMD ["--admin-index", "/app/data/generated/boundaries/admin-index.json", "--out-dir", "/app/data/generated/era5"]
