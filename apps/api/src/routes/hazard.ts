import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import type { HazardOrchestrator } from '../services/hazardOrchestrator.js';

const horizonSchema = z.enum(['now', '+6h', '+24h', '+72h', '+7d']);

function coordinateQueryParam(min: number, max: number, name: string) {
  return z
    .string({
      required_error: `${name} is required`,
      invalid_type_error: `${name} must be a single numeric query parameter`,
    })
    .trim()
    .min(1, `${name} must not be empty`)
    .refine((value) => Number.isFinite(Number(value)), {
      message: `${name} must be a valid finite number`,
    })
    .transform((value) => Number(value))
    .refine((num) => num >= min && num <= max, {
      message: `${name} must be between ${min} and ${max}`,
    });
}

const isoCodeOptional = z
  .string()
  .trim()
  .regex(/^[A-Za-z]{2}$/, 'iso must be a 2-letter ISO-3166-1 alpha-2 code')
  .transform((v) => v.toUpperCase())
  .optional();

const pointHazardQuerySchema = z
  .object({
    lat: coordinateQueryParam(-90, 90, 'lat'),
    lon: coordinateQueryParam(-180, 180, 'lon'),
    iso: isoCodeOptional,
    iso2: isoCodeOptional,
    horizon: horizonSchema.optional().default('now'),
    prov: z.string().trim().min(1).max(80).optional(),
    name: z.string().trim().min(1).max(100).optional(),
  })
  .strict();

const batchHazardBodySchema = z
  .object({
    horizon: horizonSchema.default('now'),
    units: z
      .array(
        z
          .object({
            unitId: z.string().trim().min(1).max(128),
            lat: z.number().finite().min(-90).max(90),
            lon: z.number().finite().min(-180).max(180),
            iso2: isoCodeOptional,
          })
          .strict(),
      )
      .min(1, 'units must contain at least 1 item')
      .max(100, 'units must contain at most 100 items'),
  })
  .strict();

export interface CreateHazardRouterOptions {
  orchestrator: HazardOrchestrator;
}

export function createHazardRouter(options: CreateHazardRouterOptions): Router {
  const { orchestrator } = options;
  const router = Router();

  router.get(
    '/hazard/point',
    async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const parsed = pointHazardQuerySchema.safeParse(req.query);
        if (!parsed.success) {
          res.status(400).json({
            error: 'invalid_query',
            message:
              'Invalid query parameters. Provide valid numeric lat (-90..90), lon (-180..180), and optional iso/horizon/prov/name.',
            issues: parsed.error.issues.map((issue) => ({
              path: issue.path.join('.'),
              message: issue.message,
            })),
          });
          return;
        }

        const payload = await orchestrator.getPointHazard({
          lat: parsed.data.lat,
          lon: parsed.data.lon,
          iso2: parsed.data.iso ?? parsed.data.iso2 ?? null,
          horizon: parsed.data.horizon,
          province: parsed.data.prov,
          name: parsed.data.name,
        });

        res.status(200).json(payload);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/hazard/batch',
    async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      try {
        const parsed = batchHazardBodySchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({
            error: 'invalid_body',
            message:
              'Invalid batch request body. Provide horizon and 1..100 units with valid unitId, lat, lon.',
            issues: parsed.error.issues.map((issue) => ({
              path: issue.path.join('.'),
              message: issue.message,
            })),
          });
          return;
        }

        const payload = await orchestrator.getBatchHazard(parsed.data);
        res.status(200).json(payload);
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
