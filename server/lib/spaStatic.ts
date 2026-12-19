import express from 'express';
import fs from 'fs';
import path from 'path';

const ASSET_CACHE = 'public, max-age=31536000, immutable';

type Encoding = 'br' | 'gzip';
type Variants = Partial<Record<Encoding, string>>;

/**
 * Which encodings the browser accepts, from Accept-Encoding. `br;q=0` means "not br".
 */
export function acceptedEncodings(header: unknown): Set<string> {
  const accepted = new Set<string>();
  if (typeof header !== 'string') return accepted;
  for (const part of header.split(',')) {
    const [name, ...params] = part.trim().toLowerCase().split(';');
    if (!name) continue;
    const q = params.map((p) => p.trim()).find((p) => p.startsWith('q='));
    if (q && !(Number.parseFloat(q.slice(2)) > 0)) continue;
    accepted.add(name.trim());
  }
  return accepted;
}

/**
 * Finds the .br / .gz copies written by scripts/precompress-dist.mjs.
 * Keyed by the plain file name, so a request can only ever select a file that was
 * listed here at start-up (no path from the request reaches the file system).
 */
export function findPrecompressed(assetsDir: string): Map<string, Variants> {
  const found = new Map<string, Variants>();
  let names: string[];
  try {
    names = fs.readdirSync(assetsDir);
  } catch {
    return found;
  }
  const all = new Set(names);
  for (const name of names) {
    if (name.endsWith('.br') || name.endsWith('.gz')) continue;
    const variants: Variants = {};
    if (all.has(`${name}.br`)) variants.br = `${name}.br`;
    if (all.has(`${name}.gz`)) variants.gzip = `${name}.gz`;
    if (variants.br || variants.gzip) found.set(name, variants);
  }
  return found;
}

/**
 * Serves the built SPA.
 *
 * Hashed files under /assets are immutable. A request for an /assets file that
 * this revision does not have gets a plain 404 (never index.html). Otherwise,
 * during a rollout, a browser holding the other revision's index.html would get
 * HTML for a JavaScript URL and the page would stay blank. The client's boot
 * recovery script reloads once on such a failure.
 *
 * Scripts and styles are sent brotli- or gzip-compressed from the copies made at
 * build time when the browser accepts them; the plain file is the fallback.
 */
export function mountSpaStatic(app: express.Express, distPath: string): void {
  const assetsDir = path.join(distPath, 'assets');
  const precompressed = findPrecompressed(assetsDir);
  const plain = express.static(assetsDir, {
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
      res.setHeader('Cache-Control', ASSET_CACHE);
    },
  });
  app.use(
    '/assets',
    (req: express.Request, res: express.Response, next: express.NextFunction) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') return next();
      let name: string;
      try {
        name = decodeURIComponent(req.path.slice(1));
      } catch {
        return next();
      }
      const variants = precompressed.get(name);
      if (!variants) return next();
      // Caches must keep the compressed and plain answers apart.
      res.vary('Accept-Encoding');
      const accepted = acceptedEncodings(req.headers['accept-encoding']);
      const encoding: Encoding | null =
        variants.br && accepted.has('br') ? 'br' : variants.gzip && accepted.has('gzip') ? 'gzip' : null;
      if (!encoding) return next();
      res.type(path.extname(name));
      res.setHeader('Content-Encoding', encoding);
      res.setHeader('Cache-Control', ASSET_CACHE);
      // File name from the start-up listing, resolved under assetsDir only.
      res.sendFile(variants[encoding] as string, { root: assetsDir, cacheControl: false, lastModified: false, acceptRanges: false }, (err) => {
        if (!err || res.headersSent) return;
        // The copy vanished: answer with the plain file instead.
        res.removeHeader('Content-Encoding');
        res.removeHeader('Content-Type');
        next();
      });
    },
    plain,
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
