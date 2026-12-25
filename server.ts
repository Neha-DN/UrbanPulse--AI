import 'dotenv/config';
import express, { type Request, type Response, type NextFunction } from 'express';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import healthRouter from './server/routes/health.ts';
import authRouter from './server/routes/auth.ts';
import aiRouter from './server/routes/ai.ts';
import portalsRouter from './server/routes/portals.ts';
import uploadsRouter from './server/routes/uploads.ts';
import complaintsRouter from './server/routes/complaints.ts';
import workerRouter from './server/routes/worker.ts';
import adminRouter from './server/routes/admin.ts';
import wasteRouter from './server/routes/waste.ts';
import karmaRouter from './server/routes/karma.ts';
import notificationsRouter from './server/routes/notifications.ts';
import locationRouter from './server/routes/location.ts';
import roadImpactRouter from './server/routes/roadImpact.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env['PORT'] ?? '3000');
const isProd = process.env['NODE_ENV'] === 'production';

// Trust reverse proxy headers cleanly (Cloud Run / local proxy)
app.set('trust proxy', 1);

// Basic security headers (omit X-Frame-Options to remain compatible with preview iframe)
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  if (isProd && (req.secure || req.headers['x-forwarded-proto'] === 'https')) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
});

// Scoped CORS (never wildcard '*' on authenticated APIs)
const allowedOrigins = (process.env['CORS_ALLOWED_ORIGINS'] ?? '')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);

app.use('/api', (req, res, next) => {
  const origin = req.headers.origin;
  if (origin && allowedOrigins.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Requested-With');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, PUT, DELETE, OPTIONS');
  }
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  next();
});

app.use(express.json({ limit: '2mb' }));

// ==============================================================================
// UrbanPulse AI REST API Routes
// ==============================================================================
app.use('/api/health', healthRouter);
app.use('/api/auth', authRouter);
app.use('/api/ai', aiRouter);
app.use('/api/uploads', uploadsRouter);
app.use('/api/complaints', complaintsRouter);
app.use('/api/worker', workerRouter);
app.use('/api/admin', adminRouter);
app.use('/api/civic-trust', karmaRouter);
app.use('/api/karma', karmaRouter);
app.use('/api/notifications', notificationsRouter);
app.use('/api/location', locationRouter);
app.use('/api/road-impact', roadImpactRouter);
app.use('/api', wasteRouter);
app.use('/api', portalsRouter);

// API 404 handler
app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'NOT_FOUND', message: 'API endpoint not found.' });
});

// Sanitized Express error handler
app.use((err: Error & { status?: number; type?: string }, _req: Request, res: Response, _next: NextFunction) => {
  if (err.type === 'entity.parse.failed' || (err instanceof SyntaxError && err.status === 400)) {
    res.status(400).json({ error: 'INVALID_JSON', message: 'Malformed JSON request body.' });
    return;
  }
  if (err.type === 'entity.too.large' || err.status === 413) {
    res.status(413).json({ error: 'PAYLOAD_TOO_LARGE', message: 'Request body exceeds the allowed size limit.' });
    return;
  }
  console.error('Unhandled server error:', err.message);
  res.status(500).json({ error: 'INTERNAL_SERVER_ERROR', message: 'An unexpected server error occurred.' });
});

async function startServer() {
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (req, res) => {
      if (req.path.startsWith('/assets/') || path.extname(req.path)) {
        res.status(404).type('text/plain').send('Not Found');
        return;
      }
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found. Run npm run build first.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`UrbanPulse AI server listening on http://0.0.0.0:${PORT} (${isProd ? 'production' : 'development'})`);
  });
}

startServer().catch((err) => {
  console.error('Server startup failed:', err);
  process.exit(1);
});
