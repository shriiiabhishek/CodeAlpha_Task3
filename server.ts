import 'dotenv/config';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { createAuthRouter, verifyCsrfProtection } from './server/auth.ts';
import { initDatabase } from './server/db.ts';
import { realtimeHub } from './server/realtime.ts';
import { createApiRouter } from './server/routes.ts';

export async function createAppServer() {
  initDatabase();

  const app = express();
  app.set('trust proxy', true);
  app.use(express.json({ limit: '1mb' }));
  app.use(verifyCsrfProtection);

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', service: 'taskflow' });
  });

  app.use('/api/auth', createAuthRouter());
  app.use('/api', createApiRouter());

  const server = http.createServer(app);
  realtimeHub.attach(server);

  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  return { app, server };
}

const isMainModule =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename);

if (isMainModule) {
  const port = Number(process.env.PORT ?? 3000);
  createAppServer().then(({ server }) => {
    server.listen(port, '0.0.0.0', () => {
      console.log(`TaskFlow server listening on http://0.0.0.0:${port}`);
    });
  });
}
