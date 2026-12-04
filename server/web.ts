import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import express, { type RequestHandler } from 'express';

const immutableDirectories = /[\\/](?:_expo[\\/]static|assets)[\\/]/;

export function webRootFromEnv(env: Record<string, string | undefined>) {
  return resolve(env.WEB_DIST_DIR || 'dist');
}

// Fails fast so a deploy without the Expo Web export never becomes healthy.
export function assertWebRoot(root: string) {
  if (!existsSync(join(root, 'index.html'))) {
    throw new Error(`Expo Web export not found at ${root}. Run "npm run build:web" first.`);
  }
}

// Serves the Expo static export (one HTML file per route). There is deliberately
// no catch-all to index.html: unknown pages get the exported 404 page.
export function webStatic(root: string, env: Record<string, string | undefined> = process.env): RequestHandler {
  const router = express.Router();
  // Only an explicit opt-out permits indexing. This router is mounted after /api.
  const noindex = env.WEB_NOINDEX !== 'false';
  router.use((_request, response, next) => {
    if (noindex) response.setHeader('X-Robots-Tag', 'noindex, nofollow');
    next();
  });
  const notFound = join(root, '+not-found.html');
  router.use(express.static(root, {
    extensions: ['html'],
    redirect: false,
    setHeaders(response, filePath) {
      // Hashed build output is immutable; HTML and unhashed files must revalidate.
      const relative = '/' + filePath.slice(root.length).replace(/\\/g, '/').replace(/^\/+/, '');
      response.setHeader('Cache-Control', immutableDirectories.test(relative) && !relative.endsWith('.html')
        ? 'public, max-age=31536000, immutable'
        : 'no-cache');
    },
  }));
  router.use((_request, response) => {
    response.set('Cache-Control', 'no-store').status(404);
    if (existsSync(notFound)) response.type('html').sendFile(notFound, { cacheControl: false });
    else response.type('text/plain').send('Not found');
  });
  return router;
}
