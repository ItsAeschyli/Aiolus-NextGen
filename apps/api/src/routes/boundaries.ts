import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import type { BoundariesStore } from '../boundaries/store.js';

const TILE_FILENAME_ALLOWLIST = /^[a-z0-9_-]+\.(pmtiles|json)$/;
const EXPOSED_TILE_HEADERS = 'Content-Range, Content-Length, Accept-Ranges, ETag';

const childrenQuerySchema = z
  .object({
    parentId: z.string().trim().max(128).optional(),
  })
  .strict();

interface ParsedByteRange {
  start: number;
  end: number;
}

function parseSingleByteRange(rangeHeader: string, fileSize: number): ParsedByteRange | 'invalid' {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
  if (!match) {
    return 'invalid';
  }

  const startStr = match[1] ?? '';
  const endStr = match[2] ?? '';

  if (startStr === '' && endStr === '') {
    return 'invalid';
  }

  if (fileSize === 0) {
    return 'invalid';
  }

  let start: number;
  let end: number;

  if (startStr === '') {
    // Suffix byte range: bytes=-N (last N bytes)
    const suffixLength = Number.parseInt(endStr, 10);
    if (!Number.isFinite(suffixLength) || suffixLength <= 0) {
      return 'invalid';
    }
    start = Math.max(0, fileSize - suffixLength);
    end = fileSize - 1;
  } else {
    start = Number.parseInt(startStr, 10);
    if (!Number.isFinite(start) || start < 0 || start >= fileSize) {
      return 'invalid';
    }
    if (endStr === '') {
      end = fileSize - 1;
    } else {
      end = Number.parseInt(endStr, 10);
      if (!Number.isFinite(end) || end < start) {
        return 'invalid';
      }
      end = Math.min(end, fileSize - 1);
    }
  }

  return { start, end };
}

function buildEtag(size: number, mtimeMs: number): string {
  return `"${size.toString(16)}-${Math.trunc(mtimeMs).toString(16)}"`;
}

function contentTypeForTile(filename: string): string {
  return filename.endsWith('.json')
    ? 'application/json; charset=utf-8'
    : 'application/octet-stream';
}

function isEnoent(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: unknown }).code === 'ENOENT'
  );
}

export interface CreateBoundariesRouterOptions {
  store: BoundariesStore;
}

export function createBoundariesRouter(options: CreateBoundariesRouterOptions): Router {
  const { store } = options;
  const router = Router();

  const handleTileRequest = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const rawFilename = req.params.filename;
      const filename = Array.isArray(rawFilename) ? rawFilename[0] : rawFilename;

      if (!filename || !TILE_FILENAME_ALLOWLIST.test(filename)) {
        res.status(400).json({
          error: 'invalid_tile_filename',
          message: 'Filename must match /^[a-z0-9_-]+\\.(pmtiles|json)$/.',
        });
        return;
      }

      const boundariesDir = store.getBoundariesDir();
      const resolvedPath = path.resolve(boundariesDir, filename);
      const expectedPrefix = boundariesDir.endsWith(path.sep)
        ? boundariesDir
        : `${boundariesDir}${path.sep}`;

      if (!resolvedPath.startsWith(expectedPrefix)) {
        res.status(400).json({
          error: 'invalid_tile_filename',
          message: 'Path traversal is not permitted.',
        });
        return;
      }

      let stat: fs.Stats;
      try {
        stat = await fsp.stat(resolvedPath);
      } catch (err) {
        if (isEnoent(err)) {
          res.status(404).json({
            error: 'tile_not_found',
            message: 'Requested boundary tile file does not exist.',
          });
          return;
        }
        throw err;
      }

      if (!stat.isFile()) {
        res.status(404).json({
          error: 'tile_not_found',
          message: 'Requested boundary tile file does not exist.',
        });
        return;
      }

      const fileSize = stat.size;
      const etag = buildEtag(fileSize, stat.mtimeMs);
      const isHead = req.method === 'HEAD';

      res.setHeader('Content-Type', contentTypeForTile(filename));
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('ETag', etag);
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.setHeader('Access-Control-Expose-Headers', EXPOSED_TILE_HEADERS);

      const rangeHeader = req.headers.range;
      const ifNoneMatch = req.headers['if-none-match'];

      if (!rangeHeader && typeof ifNoneMatch === 'string' && ifNoneMatch.trim() === etag) {
        res.status(304).end();
        return;
      }

      if (typeof rangeHeader === 'string' && rangeHeader.trim().length > 0) {
        const parsedRange = parseSingleByteRange(rangeHeader, fileSize);
        if (parsedRange === 'invalid') {
          res.setHeader('Content-Range', `bytes */${fileSize}`);
          res.status(416).json({
            error: 'range_not_satisfiable',
            message: 'Requested byte range is out of bounds.',
          });
          return;
        }

        const { start, end } = parsedRange;
        const chunkLength = end - start + 1;

        res.status(206);
        res.setHeader('Content-Range', `bytes ${start}-${end}/${fileSize}`);
        res.setHeader('Content-Length', String(chunkLength));

        if (isHead) {
          res.end();
          return;
        }

        const stream = fs.createReadStream(resolvedPath, { start, end });
        stream.on('error', (streamErr) => {
          if (!res.headersSent) {
            next(streamErr);
          } else {
            res.destroy(streamErr);
          }
        });
        stream.pipe(res);
        return;
      }

      res.status(200);
      res.setHeader('Content-Length', String(fileSize));

      if (isHead) {
        res.end();
        return;
      }

      const stream = fs.createReadStream(resolvedPath);
      stream.on('error', (streamErr) => {
        if (!res.headersSent) {
          next(streamErr);
        } else {
          res.destroy(streamErr);
        }
      });
      stream.pipe(res);
    } catch (err) {
      next(err);
    }
  };

  router.get('/tiles/:filename', handleTileRequest);
  router.head('/tiles/:filename', handleTileRequest);

  router.get(
    '/boundaries/manifest',
    async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const manifest = await store.getManifest();
        if (!manifest) {
          res.status(503).json({
            error: 'boundaries_unavailable',
            message: 'Boundary manifest artifact is not available.',
          });
          return;
        }
        res.status(200).json(manifest);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/boundaries/children',
    async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const parsed = childrenQuerySchema.safeParse(req.query);
        if (!parsed.success) {
          res.status(400).json({
            error: 'invalid_query',
            message: 'Invalid query parameters for boundaries/children.',
            issues: parsed.error.issues.map((issue) => ({
              path: issue.path.join('.'),
              message: issue.message,
            })),
          });
          return;
        }

        const rawParent = parsed.data.parentId;
        const normalizedParentId =
          !rawParent || rawParent.length === 0 || rawParent.toLowerCase() === 'world'
            ? 'world'
            : rawParent;

        const items = await store.getChildren(normalizedParentId);
        if (items === null) {
          res.status(503).json({
            error: 'boundaries_unavailable',
            message: 'Boundary index artifact is not available.',
          });
          return;
        }

        res.status(200).json({
          parentId: normalizedParentId,
          count: items.length,
          items,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/boundaries/unit/:unitId',
    async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const rawUnitId = req.params.unitId;
        const unitId = Array.isArray(rawUnitId) ? rawUnitId[0] : rawUnitId;

        if (!unitId || unitId.trim().length === 0 || unitId.length > 128) {
          res.status(400).json({
            error: 'invalid_unit_id',
            message: 'Provide a valid administrative unitId.',
          });
          return;
        }

        const detail = await store.getUnitDetail(unitId.trim());
        if (detail === 'unavailable') {
          res.status(503).json({
            error: 'boundaries_unavailable',
            message: 'Boundary index artifact is not available.',
          });
          return;
        }

        if (detail === null) {
          res.status(404).json({
            error: 'unit_not_found',
            message: 'Administrative unit not found.',
          });
          return;
        }

        res.status(200).json(detail);
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
