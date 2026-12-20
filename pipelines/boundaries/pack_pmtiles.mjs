#!/usr/bin/env node
/**
 * Self-contained PMTiles v3 + MVT v2 packer for Aiolus M2 Boundaries Pipeline.
 *
 * Converts a simplified GeoJSON FeatureCollection into a spec-compliant
 * PMTiles v3 archive containing gzipped Mapbox Vector Tiles (MVT v2),
 * using geojson-vt + vt-pbf + Hilbert-curve tile IDs from pmtiles v4.
 *
 * Usage:
 *   node pack_pmtiles.mjs \
 *     --input adm0.geojson \
 *     --output ../../data/generated/boundaries/adm0.pmtiles \
 *     --layer adm0 \
 *     --minzoom 0 \
 *     --maxzoom 5 \
 *     --name "Aiolus ADM0 Countries" \
 *     --attribution "Natural Earth (Public Domain)"
 */

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import crypto from "node:crypto";
import geojsonvt from "geojson-vt";
import vtpbf from "vt-pbf";
import { zxyToTileId, Compression, TileType } from "pmtiles";

const HEADER_SIZE = 127;
const MAX_ROOT_DIR_BYTES = 16384 - HEADER_SIZE;

function parseArgs(argv) {
  const args = {};
  for (let i = 2; i < argv.length; i++) {
    const key = argv[i];
    if (key.startsWith("--")) {
      args[key.slice(2)] = argv[i + 1];
      i++;
    }
  }
  const required = ["input", "output", "layer", "minzoom", "maxzoom"];
  for (const req of required) {
    if (args[req] === undefined) {
      throw new Error(`Missing required argument --${req}`);
    }
  }
  return {
    input: args.input,
    output: args.output,
    layer: args.layer,
    minZoom: Number.parseInt(args.minzoom, 10),
    maxZoom: Number.parseInt(args.maxzoom, 10),
    name: args.name || args.layer,
    description: args.description || `Aiolus administrative boundaries (${args.layer})`,
    attribution: args.attribution || "Natural Earth; geoBoundaries (CC BY 4.0)",
    tolerance: args.tolerance !== undefined ? Number.parseFloat(args.tolerance) : 3,
  };
}

function lonToTileX(lon, z) {
  const n = 1 << z;
  const clamped = Math.max(-180, Math.min(180 - 1e-9, lon));
  return Math.max(0, Math.min(n - 1, Math.floor(((clamped + 180) / 360) * n)));
}

function latToTileY(lat, z) {
  const n = 1 << z;
  const clamped = Math.max(-85.0511, Math.min(85.0511, lat));
  const rad = (clamped * Math.PI) / 180;
  const y = Math.floor(((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n);
  return Math.max(0, Math.min(n - 1, y));
}

function updateBboxFromCoords(coords, bbox) {
  if (typeof coords[0] === "number") {
    const lon = coords[0];
    const lat = coords[1];
    if (lon < bbox[0]) bbox[0] = lon;
    if (lat < bbox[1]) bbox[1] = lat;
    if (lon > bbox[2]) bbox[2] = lon;
    if (lat > bbox[3]) bbox[3] = lat;
    return;
  }
  for (let i = 0; i < coords.length; i++) {
    updateBboxFromCoords(coords[i], bbox);
  }
}

function featureBbox(feature) {
  const bbox = [Infinity, Infinity, -Infinity, -Infinity];
  if (feature.geometry && feature.geometry.coordinates) {
    updateBboxFromCoords(feature.geometry.coordinates, bbox);
  }
  return bbox;
}

function encodeVarint(value, out) {
  let v = BigInt(value);
  while (v >= 0x80n) {
    out.push(Number((v & 0x7fn) | 0x80n));
    v >>= 7n;
  }
  out.push(Number(v));
}

function serializeDirectory(entries) {
  const out = [];
  encodeVarint(entries.length, out);

  let lastId = 0;
  for (const e of entries) {
    encodeVarint(e.tileId - lastId, out);
    lastId = e.tileId;
  }
  for (const e of entries) {
    encodeVarint(e.runLength, out);
  }
  for (const e of entries) {
    encodeVarint(e.length, out);
  }
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (i > 0 && e.offset === entries[i - 1].offset + entries[i - 1].length) {
      encodeVarint(0, out);
    } else {
      encodeVarint(e.offset + 1, out);
    }
  }
  return Buffer.from(out);
}

function buildDirectories(entries) {
  // First try single root directory without leaves
  const rawRoot = serializeDirectory(entries);
  const gzRoot = zlib.gzipSync(rawRoot, { level: 9 });
  if (gzRoot.length <= MAX_ROOT_DIR_BYTES) {
    return {
      rootDirBytes: gzRoot,
      leafDirBytes: Buffer.alloc(0),
    };
  }

  // Split into leaf directories so root directory fits in initial 16KB fetch
  let leafSize = Math.max(256, Math.ceil(entries.length / 64));
  while (true) {
    const rootEntries = [];
    const leafBuffers = [];
    let leafOffset = 0;
    for (let i = 0; i < entries.length; i += leafSize) {
      const slice = entries.slice(i, i + leafSize);
      const gzLeaf = zlib.gzipSync(serializeDirectory(slice), { level: 9 });
      rootEntries.push({
        tileId: slice[0].tileId,
        offset: leafOffset,
        length: gzLeaf.length,
        runLength: 0,
      });
      leafBuffers.push(gzLeaf);
      leafOffset += gzLeaf.length;
    }
    const gzRootCandidate = zlib.gzipSync(serializeDirectory(rootEntries), { level: 9 });
    if (gzRootCandidate.length <= MAX_ROOT_DIR_BYTES || leafSize >= entries.length) {
      return {
        rootDirBytes: gzRootCandidate,
        leafDirBytes: Buffer.concat(leafBuffers),
      };
    }
    leafSize *= 2;
  }
}

function writeHeader(params) {
  const buf = Buffer.alloc(HEADER_SIZE);
  // Magic: "PMTiles"
  buf.write("PMTiles", 0, 7, "ascii");
  // Spec version 3
  buf.writeUInt8(3, 7);

  buf.writeBigUInt64LE(BigInt(params.rootDirectoryOffset), 8);
  buf.writeBigUInt64LE(BigInt(params.rootDirectoryLength), 16);
  buf.writeBigUInt64LE(BigInt(params.jsonMetadataOffset), 24);
  buf.writeBigUInt64LE(BigInt(params.jsonMetadataLength), 32);
  buf.writeBigUInt64LE(BigInt(params.leafDirectoryOffset), 40);
  buf.writeBigUInt64LE(BigInt(params.leafDirectoryLength), 48);
  buf.writeBigUInt64LE(BigInt(params.tileDataOffset), 56);
  buf.writeBigUInt64LE(BigInt(params.tileDataLength), 64);

  buf.writeBigUInt64LE(BigInt(params.numAddressedTiles), 72);
  buf.writeBigUInt64LE(BigInt(params.numTileEntries), 80);
  buf.writeBigUInt64LE(BigInt(params.numTileContents), 88);

  buf.writeUInt8(params.clustered ? 1 : 0, 96);
  buf.writeUInt8(Compression.Gzip, 97); // internalCompression
  buf.writeUInt8(Compression.Gzip, 98); // tileCompression
  buf.writeUInt8(TileType.Mvt, 99); // tileType

  buf.writeUInt8(params.minZoom, 100);
  buf.writeUInt8(params.maxZoom, 101);

  buf.writeInt32LE(Math.round(params.minLon * 1e7), 102);
  buf.writeInt32LE(Math.round(params.minLat * 1e7), 106);
  buf.writeInt32LE(Math.round(params.maxLon * 1e7), 110);
  buf.writeInt32LE(Math.round(params.maxLat * 1e7), 114);

  buf.writeUInt8(params.centerZoom, 118);
  buf.writeInt32LE(Math.round(params.centerLon * 1e7), 119);
  buf.writeInt32LE(Math.round(params.centerLat * 1e7), 123);

  return buf;
}

function inferFieldSchema(features) {
  const fields = {};
  for (const f of features) {
    const props = f.properties || {};
    for (const [k, v] of Object.entries(props)) {
      if (fields[k]) continue;
      if (typeof v === "number") fields[k] = "Number";
      else if (typeof v === "boolean") fields[k] = "Boolean";
      else if (typeof v === "string") fields[k] = "String";
    }
  }
  return fields;
}

function main() {
  const opts = parseArgs(process.argv);
  const raw = fs.readFileSync(opts.input, "utf8");
  const geojson = JSON.parse(raw);

  if (!geojson || geojson.type !== "FeatureCollection" || !Array.isArray(geojson.features)) {
    throw new Error(`Input ${opts.input} is not a valid GeoJSON FeatureCollection`);
  }

  const globalBbox = [Infinity, Infinity, -Infinity, -Infinity];
  const featureBboxes = [];
  for (const f of geojson.features) {
    const bb = featureBbox(f);
    if (!Number.isFinite(bb[0])) continue;
    featureBboxes.push(bb);
    if (bb[0] < globalBbox[0]) globalBbox[0] = bb[0];
    if (bb[1] < globalBbox[1]) globalBbox[1] = bb[1];
    if (bb[2] > globalBbox[2]) globalBbox[2] = bb[2];
    if (bb[3] > globalBbox[3]) globalBbox[3] = bb[3];
  }

  globalBbox[0] = Math.max(-180, globalBbox[0]);
  globalBbox[1] = Math.max(-85.0511, globalBbox[1]);
  globalBbox[2] = Math.min(180, globalBbox[2]);
  globalBbox[3] = Math.min(85.0511, globalBbox[3]);

  // Build geojson-vt index with full zoom coverage
  const tileIndex = geojsonvt(geojson, {
    maxZoom: opts.maxZoom,
    indexMaxZoom: Math.min(opts.maxZoom, 5),
    indexMaxPoints: 100000,
    tolerance: opts.tolerance,
    extent: 4096,
    buffer: 64,
    lineMetrics: false,
    promoteId: null,
    generateId: false,
  });

  // Collect candidate tiles per zoom from feature bounding boxes
  const rawTiles = [];
  for (let z = opts.minZoom; z <= opts.maxZoom; z++) {
    const seen = new Set();
    for (const bb of featureBboxes) {
      const minX = lonToTileX(bb[0], z);
      const maxX = lonToTileX(bb[2], z);
      const minY = latToTileY(bb[3], z);
      const maxY = latToTileY(bb[1], z);
      for (let x = minX; x <= maxX; x++) {
        for (let y = minY; y <= maxY; y++) {
          const key = `${x}/${y}`;
          if (seen.has(key)) continue;
          seen.add(key);

          const tile = tileIndex.getTile(z, x, y);
          if (!tile || !tile.features || tile.features.length === 0) continue;

          const pbf = vtpbf.fromGeojsonVt(
            { [opts.layer]: tile },
            { version: 2, extent: 4096 }
          );
          const gzTile = zlib.gzipSync(Buffer.from(pbf), { level: 9 });
          const tileId = zxyToTileId(z, x, y);
          rawTiles.push({ tileId, data: gzTile });
        }
      }
    }
  }

  if (rawTiles.length === 0) {
    throw new Error(`No vector tiles produced for ${opts.input}`);
  }

  // Sort strictly ascending by Hilbert tileId (required for clustered PMTiles v3)
  rawTiles.sort((a, b) => a.tileId - b.tileId);

  // Deduplicate tile payloads and run-length encode adjacent identical tiles
  const contentOffsetByHash = new Map();
  const uniqueChunks = [];
  let tileDataOffsetCursor = 0;

  const entries = [];
  for (const t of rawTiles) {
    const hash = crypto.createHash("sha256").update(t.data).digest("hex");
    let rec = contentOffsetByHash.get(hash);
    if (!rec) {
      rec = { offset: tileDataOffsetCursor, length: t.data.length };
      contentOffsetByHash.set(hash, rec);
      uniqueChunks.push(t.data);
      tileDataOffsetCursor += t.data.length;
    }

    const prev = entries[entries.length - 1];
    if (
      prev &&
      prev.tileId + prev.runLength === t.tileId &&
      prev.offset === rec.offset &&
      prev.length === rec.length
    ) {
      prev.runLength += 1;
    } else {
      entries.push({
        tileId: t.tileId,
        offset: rec.offset,
        length: rec.length,
        runLength: 1,
      });
    }
  }

  const tileDataBytes = Buffer.concat(uniqueChunks);
  const { rootDirBytes, leafDirBytes } = buildDirectories(entries);

  const metadata = {
    name: opts.name,
    description: opts.description,
    version: "1.0.0",
    type: "overlay",
    format: "pbf",
    attribution: opts.attribution,
    vector_layers: [
      {
        id: opts.layer,
        description: opts.description,
        minzoom: opts.minZoom,
        maxzoom: opts.maxZoom,
        fields: inferFieldSchema(geojson.features),
      },
    ],
  };
  const jsonMetadataBytes = zlib.gzipSync(Buffer.from(JSON.stringify(metadata), "utf8"), {
    level: 9,
  });

  // Layout: [Header (127)] [RootDir] [JsonMetadata] [LeafDirs] [TileData]
  const rootDirectoryOffset = HEADER_SIZE;
  const rootDirectoryLength = rootDirBytes.length;
  const jsonMetadataOffset = rootDirectoryOffset + rootDirectoryLength;
  const jsonMetadataLength = jsonMetadataBytes.length;
  const leafDirectoryOffset = jsonMetadataOffset + jsonMetadataLength;
  const leafDirectoryLength = leafDirBytes.length;
  const tileDataOffset = leafDirectoryOffset + leafDirectoryLength;
  const tileDataLength = tileDataBytes.length;

  const centerLon = (globalBbox[0] + globalBbox[2]) / 2;
  const centerLat = (globalBbox[1] + globalBbox[3]) / 2;
  const centerZoom = Math.min(opts.maxZoom, Math.max(opts.minZoom, Math.round((opts.minZoom + opts.maxZoom) / 2)));

  const headerBytes = writeHeader({
    rootDirectoryOffset,
    rootDirectoryLength,
    jsonMetadataOffset,
    jsonMetadataLength,
    leafDirectoryOffset,
    leafDirectoryLength,
    tileDataOffset,
    tileDataLength,
    numAddressedTiles: rawTiles.length,
    numTileEntries: entries.length,
    numTileContents: uniqueChunks.length,
    clustered: true,
    minZoom: opts.minZoom,
    maxZoom: opts.maxZoom,
    minLon: globalBbox[0],
    minLat: globalBbox[1],
    maxLon: globalBbox[2],
    maxLat: globalBbox[3],
    centerZoom,
    centerLon,
    centerLat,
  });

  fs.mkdirSync(path.dirname(path.resolve(opts.output)), { recursive: true });
  const archive = Buffer.concat([
    headerBytes,
    rootDirBytes,
    jsonMetadataBytes,
    leafDirBytes,
    tileDataBytes,
  ]);
  fs.writeFileSync(opts.output, archive);

  console.log(
    `[pack_pmtiles] ${path.basename(opts.output)} | layer=${opts.layer} | z=${opts.minZoom}-${opts.maxZoom} | features=${geojson.features.length} | tiles=${rawTiles.length} (unique=${uniqueChunks.length}) | size=${(archive.length / 1024).toFixed(1)} KB`
  );
}

main();
