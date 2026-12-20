#!/usr/bin/env node
/**
 * Independent PMTiles v3 + Admin Index Verification Script for Aeolus M2.
 *
 * Uses the official `pmtiles` v4 reader + `@mapbox/vector-tile` MVT decoder
 * to verify real binary tile decoding, header validity, required units,
 * Turkish diacritics/folding, disputed-borders policy, and size budgets.
 */

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { PMTiles, Compression, TileType } from "pmtiles";
import { VectorTile } from "@mapbox/vector-tile";
import Pbf from "pbf";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.resolve(__dirname, "../../data/generated/boundaries");

class NodeFileSource {
  constructor(filepath) {
    this.filepath = filepath;
    this.fd = fs.openSync(filepath, "r");
    this.size = fs.fstatSync(this.fd).size;
  }
  getKey() {
    return this.filepath;
  }
  async getBytes(offset, length) {
    const end = Math.min(offset + length, this.size);
    const toRead = Math.max(0, end - offset);
    const buf = Buffer.alloc(toRead);
    fs.readSync(this.fd, buf, 0, toRead, offset);
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    return { data: ab };
  }
  close() {
    fs.closeSync(this.fd);
  }
}

function assert(cond, msg) {
  if (!cond) {
    throw new Error(`VERIFICATION FAILED: ${msg}`);
  }
}

function lonLatToTile(lon, lat, z) {
  const n = 1 << z;
  const x = Math.floor(((lon + 180) / 360) * n);
  const rad = (lat * Math.PI) / 180;
  const y = Math.floor(((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n);
  return { x, y };
}

async function decodeTileFeatures(pmtiles, z, x, y, expectedLayer) {
  const res = await pmtiles.getZxy(z, x, y);
  if (!res || !res.data) return [];
  const raw = Buffer.from(res.data);
  // pmtiles v4 automatically decompresses tile payloads when tileCompression === Gzip,
  // but check magic bytes just in case (0x1f 0x8b = gzip).
  const mvtBuf = raw.length >= 2 && raw[0] === 0x1f && raw[1] === 0x8b ? zlib.gunzipSync(raw) : raw;
  const vt = new VectorTile(new Pbf(mvtBuf));
  const layer = vt.layers[expectedLayer];
  if (!layer) {
    throw new Error(
      `Tile ${z}/${x}/${y} missing expected source-layer "${expectedLayer}"; found: ${Object.keys(vt.layers).join(", ")}`
    );
  }
  const features = [];
  for (let i = 0; i < layer.length; i++) {
    const f = layer.feature(i);
    features.push({ id: f.id, type: f.type, properties: f.properties });
  }
  return features;
}

async function main() {
  console.log(`[verify] Inspecting artifacts in ${OUT_DIR}`);

  const requiredFiles = [
    "adm0.pmtiles",
    "adm1.pmtiles",
    "adm2_tr.pmtiles",
    "admin-index.json",
    "manifest.json",
  ];
  for (const f of requiredFiles) {
    const p = path.join(OUT_DIR, f);
    assert(fs.existsSync(p), `Missing required artifact: ${f}`);
    assert(fs.statSync(p).size > 0, `Empty artifact: ${f}`);
  }

  // 1. Check total PMTiles size budget (< 5 MB)
  const sizes = {};
  let totalPmBytes = 0;
  for (const f of ["adm0.pmtiles", "adm1.pmtiles", "adm2_tr.pmtiles"]) {
    const sz = fs.statSync(path.join(OUT_DIR, f)).size;
    sizes[f] = sz;
    totalPmBytes += sz;
  }
  console.log(
    `[verify] PMTiles sizes: adm0=${(sizes["adm0.pmtiles"] / 1024).toFixed(1)}KB, ` +
      `adm1=${(sizes["adm1.pmtiles"] / 1024).toFixed(1)}KB, ` +
      `adm2_tr=${(sizes["adm2_tr.pmtiles"] / 1024).toFixed(1)}KB | ` +
      `TOTAL=${(totalPmBytes / (1024 * 1024)).toFixed(2)}MB`
  );
  assert(
    totalPmBytes < 5 * 1024 * 1024,
    `Total PMTiles size ${(totalPmBytes / (1024 * 1024)).toFixed(2)} MB exceeds 5 MB budget!`
  );

  // 2. Verify manifest.json & admin-index.json
  const manifest = JSON.parse(fs.readFileSync(path.join(OUT_DIR, "manifest.json"), "utf8"));
  const index = JSON.parse(fs.readFileSync(path.join(OUT_DIR, "admin-index.json"), "utf8"));
  assert(Array.isArray(index) && index.length > 1000, `Unexpected admin-index.json length: ${index.length}`);

  const byId = new Map();
  let c0 = 0,
    c1 = 0,
    c2 = 0;
  let urbanCount = 0,
    polyCount = 0;

  for (const rec of index) {
    assert(typeof rec.unitId === "string" && rec.unitId.length >= 2, `Invalid unitId: ${rec.unitId}`);
    assert(!byId.has(rec.unitId), `Duplicate unitId in admin-index.json: ${rec.unitId}`);
    byId.set(rec.unitId, rec);

    assert([0, 1, 2].includes(rec.level), `Invalid level for ${rec.unitId}: ${rec.level}`);
    assert(typeof rec.iso2 === "string" && rec.iso2.length === 2, `Invalid iso2 for ${rec.unitId}`);
    assert(typeof rec.name === "string" && rec.name.length > 0, `Missing name for ${rec.unitId}`);
    assert(typeof rec.nameTr === "string" && rec.nameTr.length > 0, `Missing nameTr for ${rec.unitId}`);
    assert(typeof rec.nameEn === "string" && rec.nameEn.length > 0, `Missing nameEn for ${rec.unitId}`);
    assert(typeof rec.searchKey === "string" && rec.searchKey.length > 0, `Missing searchKey for ${rec.unitId}`);
    assert([1, 2, 3].includes(rec.tier), `Invalid tier for ${rec.unitId}`);
    assert(typeof rec.hasChildren === "boolean", `Invalid hasChildren for ${rec.unitId}`);
    assert(Array.isArray(rec.bbox) && rec.bbox.length === 4, `Invalid bbox for ${rec.unitId}`);
    assert(Array.isArray(rec.repPoint) && rec.repPoint.length === 2, `Invalid repPoint for ${rec.unitId}`);
    assert(
      rec.repPointSource === "urban_center" || rec.repPointSource === "polylabel",
      `Invalid repPointSource for ${rec.unitId}: ${rec.repPointSource}`
    );
    assert(
      rec.localizedLevelLabel && typeof rec.localizedLevelLabel.tr === "string" && typeof rec.localizedLevelLabel.en === "string",
      `Invalid localizedLevelLabel for ${rec.unitId}`
    );

    // Check repPoint within bbox (with tiny float epsilon)
    const [minLon, minLat, maxLon, maxLat] = rec.bbox;
    const [rlon, rlat] = rec.repPoint;
    assert(
      rlon >= minLon - 0.01 && rlon <= maxLon + 0.01 && rlat >= minLat - 0.01 && rlat <= maxLat + 0.01,
      `repPoint [${rlon}, ${rlat}] outside bbox [${rec.bbox}] for ${rec.unitId}`
    );

    if (rec.level === 0) c0++;
    else if (rec.level === 1) c1++;
    else if (rec.level === 2) c2++;

    if (rec.repPointSource === "urban_center") urbanCount++;
    else polyCount++;
  }

  // Check parentId referential integrity
  for (const rec of index) {
    if (rec.level === 0) {
      assert(rec.parentId === null, `ADM0 ${rec.unitId} should have parentId=null`);
    } else {
      assert(byId.has(rec.parentId), `Unit ${rec.unitId} references missing parentId ${rec.parentId}`);
    }
  }

  assert(manifest.counts.adm0 === c0, `manifest.counts.adm0 (${manifest.counts.adm0}) != ${c0}`);
  assert(manifest.counts.adm1 === c1, `manifest.counts.adm1 (${manifest.counts.adm1}) != ${c1}`);
  assert(manifest.counts.adm2 === c2, `manifest.counts.adm2 (${manifest.counts.adm2}) != ${c2}`);
  assert(c0 >= 170, `Expected >= 170 ADM0 countries, got ${c0}`);
  assert(urbanCount > 100 && polyCount > 100, `Expected both urban_center (${urbanCount}) and polylabel (${polyCount})`);

  // Key countries & policy checks
  for (const iso of ["TR", "US", "DE", "FR", "GB", "IT", "ES", "GR", "JP", "BR", "CY"]) {
    assert(byId.has(iso), `Missing ADM0 country: ${iso}`);
  }
  assert(byId.get("CY").level === 0 && byId.get("CY").parentId === null, "Cyprus must be separate ADM0");

  // All 81 Türkiye provinces
  const trProvs = index.filter((r) => r.level === 1 && r.iso2 === "TR");
  assert(trProvs.length === 81, `Expected 81 TR provinces, got ${trProvs.length}`);
  for (let i = 1; i <= 81; i++) {
    const pid = `TR:${String(i).padStart(2, "0")}`;
    assert(byId.has(pid), `Missing Türkiye province: ${pid}`);
    assert(byId.get(pid).parentId === "TR", `${pid} parentId must be TR`);
    assert(byId.get(pid).localizedLevelLabel.tr === "İl", `${pid} label.tr must be İl`);
  }
  assert(byId.get("TR:31").name === "Hatay", `TR:31 must be Hatay, got ${byId.get("TR:31").name}`);
  assert(byId.get("TR:06").name === "Ankara", `TR:06 must be Ankara`);
  assert(byId.get("TR:34").name === "İstanbul", `TR:34 must be İstanbul`);
  assert(byId.get("TR:34").searchKey === "istanbul", `TR:34 searchKey must be istanbul`);
  assert(byId.get("TR:35").name === "İzmir", `TR:35 must be İzmir`);
  assert(byId.get("TR:76").searchKey === "igdir", `TR:76 (Iğdır) searchKey must be igdir`);

  // US 50 states + DC
  const usStates = index.filter((r) => r.level === 1 && r.iso2 === "US");
  assert(usStates.length === 51, `Expected 51 US states+DC, got ${usStates.length}`);
  assert(byId.get("US:CA").localizedLevelLabel.tr === "Eyalet", "US ADM1 label.tr must be Eyalet");
  assert(byId.get("US:SD") !== undefined, "US:SD (South Dakota) must exist");

  // DE 16 states
  const deStates = index.filter((r) => r.level === 1 && r.iso2 === "DE");
  assert(deStates.length === 16, `Expected 16 DE states, got ${deStates.length}`);

  // Türkiye ADM2 districts
  const trDists = index.filter((r) => r.level === 2 && r.iso2 === "TR");
  assert(trDists.length === 973, `Expected 973 TR districts, got ${trDists.length}`);
  const cankaya = byId.get("TR:06:cankaya");
  assert(cankaya, "Missing TR:06:cankaya");
  assert(cankaya.parentId === "TR:06", `TR:06:cankaya parentId must be TR:06, got ${cankaya.parentId}`);
  assert(cankaya.name === "Çankaya", `TR:06:cankaya name must be Çankaya, got ${cankaya.name}`);
  assert(cankaya.searchKey === "cankaya", `TR:06:cankaya searchKey must be cankaya`);
  assert(cankaya.localizedLevelLabel.tr === "İlçe", "TR ADM2 label.tr must be İlçe");

  assert(byId.has("TR:34:kadikoy"), "Missing TR:34:kadikoy");
  assert(byId.has("TR:35:konak"), "Missing TR:35:konak");
  assert(byId.has("TR:31:antakya"), "Missing TR:31:antakya");

  const ankaraDists = trDists.filter((d) => d.parentId === "TR:06");
  const istanbulDists = trDists.filter((d) => d.parentId === "TR:34");
  const hatayDists = trDists.filter((d) => d.parentId === "TR:31");
  console.log(
    `[verify] Index OK: adm0=${c0}, adm1=${c1} (TR=81, US=${usStates.length}, DE=${deStates.length}), ` +
      `adm2=${c2} (Ankara=${ankaraDists.length}, İstanbul=${istanbulDists.length}, Hatay=${hatayDists.length}) | ` +
      `repPoints: urban_center=${urbanCount}, polylabel=${polyCount}`
  );

  // 3. Verify PMTiles v3 binary headers & real tile decoding
  // 3a. adm0.pmtiles
  const src0 = new NodeFileSource(path.join(OUT_DIR, "adm0.pmtiles"));
  const pm0 = new PMTiles(src0);
  const h0 = await pm0.getHeader();
  assert(h0.specVersion === 3, `adm0 specVersion=${h0.specVersion}`);
  assert(h0.tileType === TileType.Mvt, `adm0 tileType=${h0.tileType}`);
  assert(h0.tileCompression === Compression.Gzip, `adm0 tileCompression=${h0.tileCompression}`);
  const t0 = await decodeTileFeatures(pm0, 0, 0, 0, "adm0");
  const ids0 = new Set(t0.map((f) => f.properties.unitId));
  for (const iso of ["TR", "US", "DE", "FR", "GB", "IT", "ES", "GR", "JP", "BR"]) {
    assert(ids0.has(iso), `adm0 z=0/0/0 missing ${iso}`);
  }
  assert(t0.every((f) => typeof f.id === "number" && f.id > 0), "adm0 features must have positive integer id");
  console.log(`[verify] adm0.pmtiles OK: z=${h0.minZoom}-${h0.maxZoom}, tiles=${h0.numAddressedTiles}, z0/0/0 features=${t0.length}`);
  src0.close();

  // 3b. adm1.pmtiles
  const src1 = new NodeFileSource(path.join(OUT_DIR, "adm1.pmtiles"));
  const pm1 = new PMTiles(src1);
  const h1 = await pm1.getHeader();
  assert(h1.specVersion === 3, `adm1 specVersion=${h1.specVersion}`);
  assert(h1.tileType === TileType.Mvt, `adm1 tileType=${h1.tileType}`);
  // Read Türkiye z=6 tiles covering TR bbox [25.6, 35.8, 44.8, 42.1]
  const trMin6 = lonLatToTile(25.6, 42.1, 6);
  const trMax6 = lonLatToTile(44.8, 35.8, 6);
  const foundTrProvs = new Set();
  for (let x = trMin6.x; x <= trMax6.x; x++) {
    for (let y = trMin6.y; y <= trMax6.y; y++) {
      const feats = await decodeTileFeatures(pm1, 6, x, y, "adm1");
      for (const f of feats) {
        if (f.properties.iso2 === "TR") {
          foundTrProvs.add(f.properties.unitId);
        }
      }
    }
  }
  assert(foundTrProvs.size === 81, `Expected all 81 TR provinces in adm1.pmtiles z=6 tiles, found ${foundTrProvs.size}`);
  // Check Ankara z=6 tile specifically
  const ank6 = lonLatToTile(32.85, 39.92, 6);
  const ank1Feats = await decodeTileFeatures(pm1, 6, ank6.x, ank6.y, "adm1");
  assert(ank1Feats.some((f) => f.properties.unitId === "TR:06"), `adm1 z=6/${ank6.x}/${ank6.y} missing TR:06`);
  console.log(
    `[verify] adm1.pmtiles OK: z=${h1.minZoom}-${h1.maxZoom}, tiles=${h1.numAddressedTiles}, TR z=6 provinces=${foundTrProvs.size}/81 (Ankara tile 6/${ank6.x}/${ank6.y} features=${ank1Feats.length})`
  );
  src1.close();

  // 3c. adm2_tr.pmtiles
  const src2 = new NodeFileSource(path.join(OUT_DIR, "adm2_tr.pmtiles"));
  const pm2 = new PMTiles(src2);
  const h2 = await pm2.getHeader();
  assert(h2.specVersion === 3, `adm2_tr specVersion=${h2.specVersion}`);
  assert(h2.tileType === TileType.Mvt, `adm2_tr tileType=${h2.tileType}`);
  const ank2Feats = await decodeTileFeatures(pm2, 6, ank6.x, ank6.y, "adm2");
  assert(
    ank2Feats.some((f) => f.properties.unitId === "TR:06:cankaya" && f.properties.parentId === "TR:06"),
    `adm2_tr z=6/${ank6.x}/${ank6.y} missing TR:06:cankaya`
  );
  // Scan all TR z=7 tiles to confirm district coverage
  const trMin7 = lonLatToTile(25.6, 42.1, 7);
  const trMax7 = lonLatToTile(44.8, 35.8, 7);
  const foundTrDists = new Set();
  for (let x = trMin7.x; x <= trMax7.x; x++) {
    for (let y = trMin7.y; y <= trMax7.y; y++) {
      const feats = await decodeTileFeatures(pm2, 7, x, y, "adm2");
      for (const f of feats) {
        foundTrDists.add(f.properties.unitId);
      }
    }
  }
  assert(foundTrDists.has("TR:06:cankaya"), "adm2_tr z=7 missing TR:06:cankaya");
  assert(foundTrDists.has("TR:34:kadikoy"), "adm2_tr z=7 missing TR:34:kadikoy");
  assert(foundTrDists.has("TR:35:konak"), "adm2_tr z=7 missing TR:35:konak");
  assert(foundTrDists.has("TR:31:antakya"), "adm2_tr z=7 missing TR:31:antakya");
  assert(foundTrDists.size >= 970, `Expected ~973 districts in adm2_tr z=7 tiles, found ${foundTrDists.size}`);
  console.log(
    `[verify] adm2_tr.pmtiles OK: z=${h2.minZoom}-${h2.maxZoom}, tiles=${h2.numAddressedTiles}, TR z=7 districts=${foundTrDists.size}/973 (Ankara tile 6/${ank6.x}/${ank6.y} features=${ank2Feats.length})`
  );
  src2.close();

  console.log("[verify] ALL BOUNDARIES PIPELINE CHECKS PASSED 100%!");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
