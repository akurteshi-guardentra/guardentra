import express from 'express';
import path from 'path';

/**
 * Serves the built SPA.
 *
 * Hashed files under /assets are immutable. A request for an /assets file that
 * this revision does not have gets a plain 404 (never index.html). Otherwise,
 * during a rollout, a browser holding the other revision's index.html would get
 * HTML for a JavaScript URL and the page would stay blank. The client's boot
 * recovery script reloads once on such a failure.
 */
export function mountSpaStatic(app: express.Express, distPath: string): void {
  app.use(
    '/assets',
    express.static(path.join(distPath, 'assets'), {
      maxAge: '1y',
      immutable: true,
      setHeaders(res) {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      },
    }),
    (_req: express.Request, res: express.Response) => {
      res.setHeader('Cache-Control', 'no-store');
      res.status(404).type('text/plain').send('Not found');
    }
  );
  app.use(
    express.static(distPath, {
      setHeaders(res, filePath) {
        if (filePath.endsWith('index.html') || filePath.endsWith('boot-recovery.js')) {
          res.setHeader('Cache-Control', 'no-cache');
        }
      },
    })
  );
  const sendIndex = (_req: express.Request, res: express.Response) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(distPath, 'index.html'));
  };
  app.get('/', sendIndex);
  app.get('*all', sendIndex);
}
