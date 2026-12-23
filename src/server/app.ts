import fs from 'node:fs';
import path from 'node:path';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { secureHeaders } from 'hono/secure-headers';
import { authRoutes, requireSession } from './auth.js';
import { HttpError, type Deps, type Env } from './http.js';
import { equipmentRoutes } from './routes/equipment.js';
import { infraRoutes } from './routes/infra.js';
import { orgRoutes } from './routes/org.js';
import { requestRoutes } from './routes/requests.js';

export function createApp(deps: Deps) {
  const app = new Hono<Env>();

  app.use('*', secureHeaders({
    contentSecurityPolicy: {
      defaultSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", 'data:', 'blob:'],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      formAction: ["'self'"],
      frameAncestors: ["'none'"],
    },
    xFrameOptions: 'DENY',
    referrerPolicy: 'no-referrer',
  }));

  const smallBody = bodyLimit({ maxSize: 256 * 1024, onError: () => { throw new HttpError(413, 'Requisição grande demais.'); } });
  app.use('/api/*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    return c.req.path === '/api/documents' ? next() : smallBody(c, next);
  });

  app.get('/api/health', (c) => c.json({ ok: true }));
  app.route('/api/auth', authRoutes(deps));

  const api = new Hono<Env>();
  api.use('*', requireSession(deps));
  for (const routes of [orgRoutes(deps), infraRoutes(deps), equipmentRoutes(deps), requestRoutes(deps)]) api.route('/', routes);
  app.route('/api', api);
  app.all('/api/*', () => { throw new HttpError(404, 'Endereço não encontrado.'); });

  // Interface compilada (em desenvolvimento, o Vite serve a interface).
  const webRoot = path.resolve('dist/web');
  if (fs.existsSync(path.join(webRoot, 'index.html'))) {
    const index = fs.readFileSync(path.join(webRoot, 'index.html'), 'utf8');
    app.use('*', serveStatic({ root: path.relative(process.cwd(), webRoot) }));
    app.get('*', (c) => c.html(index));
  }

  app.onError((error, c) => {
    if (error instanceof HttpError) return c.json({ error: error.message, details: error.details }, error.status);
    console.error(error);
    return c.json({ error: 'Erro interno. A operação não foi concluída.' }, 500);
  });

  return app;
}
