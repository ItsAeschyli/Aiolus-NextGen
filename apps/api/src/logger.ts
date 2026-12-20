import { pino, type DestinationStream, type Logger, type LoggerOptions } from 'pino';

/**
 * Strict redaction paths so PII, auth credentials, API secrets, and
 * user coordinates are never emitted into server logs.
 */
export const REDACT_PATHS: readonly string[] = [
  'req.headers.authorization',
  'req.headers.cookie',
  'lat',
  'lon',
  'latitude',
  'longitude',
  'coordinates',
  'ip',
  'apiKey',
  'token',
  'q',
  'query',
  '*.lat',
  '*.lon',
  '*.latitude',
  '*.longitude',
  '*.coordinates',
  '*.ip',
  '*.apiKey',
  '*.token',
  '*.q',
  '*.query',
];

export interface CreateLoggerOptions {
  level?: string;
  destination?: DestinationStream;
}

export function createLogger(options: CreateLoggerOptions = {}): Logger {
  const level =
    options.level ??
    process.env.LOG_LEVEL ??
    (process.env.NODE_ENV === 'test' ? 'silent' : 'info');

  const pinoOptions: LoggerOptions = {
    level,
    base: { service: 'aeolus-api' },
    redact: {
      paths: [...REDACT_PATHS],
      censor: '[REDACTED]',
    },
  };

  return options.destination ? pino(pinoOptions, options.destination) : pino(pinoOptions);
}

export const logger: Logger = createLogger();
