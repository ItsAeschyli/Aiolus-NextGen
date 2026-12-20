# Reproducible production container for Aeolus M2 Boundaries Pipeline
# Includes Python 3.11, GDAL/OGR, felt/tippecanoe (PMTiles v3 native output), and Node.js 22 (verifier)

FROM python:3.11-slim-bookworm AS builder

RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential \
    git \
    libsqlite3-dev \
    zlib1g-dev \
    ca-certificates \
  && rm -rf /var/lib/apt/lists/*

# Build felt/tippecanoe with native PMTiles v3 output support
RUN git clone --depth 1 --branch 2.74.0 https://github.com/felt/tippecanoe.git /tmp/tippecanoe \
  && make -C /tmp/tippecanoe -j"$(nproc)" \
  && make -C /tmp/tippecanoe install \
  && rm -rf /tmp/tippecanoe

FROM python:3.11-slim-bookworm

RUN apt-get update && apt-get install -y --no-install-recommends \
    gdal-bin \
    libgdal-dev \
    libsqlite3-0 \
    zlib1g \
    curl \
    ca-certificates \
    nodejs \
    npm \
  && rm -rf /var/lib/apt/lists/*

COPY --from=builder /usr/local/bin/tippecanoe /usr/local/bin/tippecanoe
COPY --from=builder /usr/local/bin/tile-join /usr/local/bin/tile-join

WORKDIR /app/pipelines/boundaries

COPY package.json ./
RUN npm install --no-audit --no-fund

COPY build_boundaries.py pack_pmtiles.mjs verify_boundaries.mjs ./

VOLUME ["/app/data/generated/boundaries"]

ENTRYPOINT ["python3", "build_boundaries.py"]
CMD ["--out-dir", "/app/data/generated/boundaries"]
