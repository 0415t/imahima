import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import express, { type RequestHandler } from 'express';

const immutableDirectories = /[\\/](?:_expo[\\/]static|assets)[\\/]/;
const groupId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function exportedRoute(root: string, requestPath: string) {
  const route = requestPath.replace(/\/+$/, '') || '/';
  if (route === '/account') return join(root, 'account.html');
  if (route === '/groups') return join(root, 'groups', 'index.html');

  const match = route.match(/^\/groups\/([^/]+)(?:\/(chat|invite|leave|settings))?$/);
  if (!match || !groupId.test(match[1])) return undefined;
  return match[2]
    ? join(root, 'groups', '[id]', `${match[2]}.html`)
    : join(root, 'groups', '[id].html');
}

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
  const webRoot = resolve(root);
  const router = express.Router();
  // Only an explicit opt-out permits indexing. This router is mounted after /api.
  const noindex = env.WEB_NOINDEX !== 'false';
  router.use((_request, response, next) => {
    if (noindex) response.setHeader('X-Robots-Tag', 'noindex, nofollow');
    next();
  });
  const notFound = join(webRoot, '+not-found.html');
  router.use((request, response, next) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') return next();
    const file = exportedRoute(webRoot, request.path);
    if (!file || !existsSync(file)) return next();
    response.setHeader('Cache-Control', 'no-cache');
    response.sendFile(file, { cacheControl: false }, error => { if (error) next(error); });
  });
  router.use(express.static(webRoot, {
    extensions: ['html'],
    redirect: false,
    setHeaders(response, filePath) {
      // Hashed build output is immutable; HTML and unhashed files must revalidate.
      const relative = '/' + filePath.slice(webRoot.length).replace(/\\/g, '/').replace(/^\/+/, '');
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
