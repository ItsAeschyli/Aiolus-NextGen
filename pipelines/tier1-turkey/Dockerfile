# Reproducible offline container for Aeolus M6 Tier-1 Türkiye Context Pipeline
# Default mode uses Python 3.11 standard library only (zero external runtime dependencies).
# Optional build arg INSTALL_OSMIUM=true installs `osmium` for full-country Geofabrik
# `turkey-latest.osm.pbf` batch processing (`--osm-pbf /data/turkey-latest.osm.pbf`).

FROM python:3.11-slim-bookworm

ARG INSTALL_OSMIUM=false

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

RUN if [ "$INSTALL_OSMIUM" = "true" ]; then \
      apt-get update && apt-get install -y --no-install-recommends \
        ca-certificates curl g++ libboost-dev libexpat1-dev zlib1g-dev libbz2-dev \
      && pip install --no-cache-dir osmium \
      && rm -rf /var/lib/apt/lists/*; \
    fi

WORKDIR /app/pipelines/tier1-turkey

COPY build_tier1.py ./

VOLUME ["/app/data/generated/boundaries", "/app/data/generated/tier1-turkey"]

# Optional CDSE credentials (leave unset for honest availability='unavailable' on satellite layers):
#   docker run --rm -e CDSE_CLIENT_ID=... -e CDSE_CLIENT_SECRET=... \
#     -v "$(pwd)/data/generated:/app/data/generated" aeolus-tier1-turkey
#
# Optional full-country Geofabrik PBF run (build with --build-arg INSTALL_OSMIUM=true):
#   curl -L -o /tmp/turkey-latest.osm.pbf https://download.geofabrik.de/europe/turkey-latest.osm.pbf
#   docker run --rm -v /tmp:/data -v "$(pwd)/data/generated:/app/data/generated" \
#     aeolus-tier1-turkey --osm-pbf /data/turkey-latest.osm.pbf

ENTRYPOINT ["python3", "build_tier1.py"]
CMD ["--admin-index", "/app/data/generated/boundaries/admin-index.json", "--out-dir", "/app/data/generated/tier1-turkey"]
