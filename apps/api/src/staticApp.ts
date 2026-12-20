import path from 'node:path';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';

/**
 * Wraps the API Express app so a production build can serve the Vite/PWA
 * frontend and the `/api/v1` routes from a single origin and port.
 */
export function createCombinedApp(apiApp: Express, webDistDir: string): Express {
  const indexHtmlPath = path.join(webDistDir, 'index.html');
  const app = express();
  app.disable('x-powered-by');

  app.use(
    express.static(webDistDir, {
      index: false,
      setHeaders(res, filePath) {
        if (
          filePath.endsWith('sw.js') ||
          filePath.endsWith('registerSW.js') ||
          filePath.endsWith('manifest.webmanifest')
        ) {
          res.setHeader('Cache-Control', 'no-cache');
        } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        }
      },
    }),
  );

  app.use((req: Request, res: Response, next: NextFunction): void => {
    if (req.path === '/api' || req.path.startsWith('/api/')) {
      apiApp(req, res, next);
      return;
    }
    next();
  });

  // SPA fallback for client-side deep links; API routes were handled above.
  app.get('*', (_req: Request, res: Response, next: NextFunction): void => {
    res.sendFile(indexHtmlPath, { headers: { 'Cache-Control': 'no-cache' } }, (error) => {
      if (error) {
        next(error);
      }
    });
  });

  return app;
}
