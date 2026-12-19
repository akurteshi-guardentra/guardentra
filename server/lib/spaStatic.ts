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
      // No Last-Modified and no byte ranges: with them a browser keeps a download that
      // was cut off and later tries to complete it with a range request. Behind a
      // compressing proxy the two halves need not match, and the stitched file is
      // broken yet cached as immutable (staging, 19 Dec 2026). Without them a cut-off
      // download is simply dropped and fetched again in full.
      lastModified: false,
      acceptRanges: false,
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
