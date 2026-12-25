import cors from 'cors';
import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import appointmentsRoutes from './routes/appointments';
import authRoutes from './routes/auth';
import billingRoutes from './routes/billing';
import documentsRoutes from './routes/documents';
import evolutionRoutes from './routes/evolution';
import inventoryRoutes from './routes/inventory';
import logsRoutes from './routes/logs';
import mobileBridgeRoutes from './routes/mobileBridge';
import orthoticsRoutes from './routes/orthotics';
import patientsRoutes from './routes/patients';
import podogramaRoutes from './routes/podograma';
import reportsRoutes from './routes/reports';
import riskAssessmentsRoutes from './routes/riskAssessments';
import settingsRoutes from './routes/settings';
import visitsRoutes from './routes/visits';
import whatsappBotRoutes from './routes/whatsappBot';

export interface ServerOptions {
  staticDir?: string;
  host?: string;
  port?: number;
}

export interface StartedServer {
  app: express.Express;
  server: http.Server;
  host: string;
  port: number;
  url: string;
}

const LOOPBACK_ORIGIN_RE = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i;

// WHATWG Fetch / Node Undici forbidden ports — ephemeral port 0 on Windows can occasionally
// bind to one of these (e.g., 5060/5061/6000/6566/6665-6669/10080), causing fetch() to throw.
const FETCH_UNSAFE_PORTS = new Set([
  1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95,
  101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179,
  389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601,
  636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 5060, 5061, 6000, 6566,
  6665, 6666, 6667, 6668, 6669, 6697, 10080,
]);

export function createExpressApp(staticDir?: string): express.Express {
  const app = express();

  app.use(
    cors({
      origin(origin, callback) {
        // Allow requests with no Origin header (Electron / same-origin / server-to-server)
        // and explicit loopback origins only — blocks random browser tabs from calling localhost API.
        if (!origin || LOOPBACK_ORIGIN_RE.test(origin)) {
          callback(null, true);
          return;
        }
        callback(null, false);
      },
      credentials: false,
    })
  );
  app.use(express.json({ limit: '25mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, service: 'podologia-clinic-api', phase: 6 });
  });

  app.use('/api/auth', authRoutes);
  app.use('/api/patients', evolutionRoutes);
  app.use('/api/patients', patientsRoutes);
  app.use('/api/appointments', appointmentsRoutes);
  app.use('/api/inventory', inventoryRoutes);
  app.use('/api/billing', billingRoutes);
  app.use('/api/podograma', podogramaRoutes);
  app.use('/api/logs', logsRoutes);
  app.use('/api/settings', settingsRoutes);
  app.use('/api/mobile-bridge', mobileBridgeRoutes);
  app.use('/api/reports', reportsRoutes);
  app.use('/api/risk-assessments', riskAssessmentsRoutes);
  app.use('/api/orthotics', orthoticsRoutes);
  app.use('/api/whatsapp-bot', whatsappBotRoutes);
  app.use('/api', visitsRoutes);
  app.use('/api', documentsRoutes);

  // Serve built React frontend when running packaged app or production server
  if (staticDir && fs.existsSync(staticDir)) {
    app.use(express.static(staticDir));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/')) {
        next();
        return;
      }
      res.sendFile(path.join(staticDir, 'index.html'));
    });
  }

  // Fallback JSON 404 for unknown API routes
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'La ruta solicitada no existe en el servidor.' });
  });

  // Global error handler returning safe Spanish errors
  app.use(
    (err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      console.error('[server] Unhandled error:', err);
      res.status(500).json({
        error: 'Ocurrió un error interno en el servidor. Intenta nuevamente.',
      });
    }
  );

  return app;
}

/**
 * Starts the embedded Express server. If the preferred port is in use, automatically
 * falls back to an available ephemeral port so the desktop app never fails to boot.
 */
export async function startEmbeddedServer(options: ServerOptions = {}): Promise<StartedServer> {
  const host = options.host ?? '127.0.0.1';
  const preferredPort = options.port ?? 3456;
  const app = createExpressApp(options.staticDir);

  const bindOnce = (portToTry: number): Promise<StartedServer> =>
    new Promise((resolve, reject) => {
      const server = http.createServer(app);

      const onError = (err: NodeJS.ErrnoException) => {
        if (err.code === 'EADDRINUSE' && portToTry !== 0) {
          console.warn(`[server] Port ${portToTry} is in use; binding to an ephemeral port.`);
          server.listen(0, host);
        } else {
          reject(err);
        }
      };

      server.once('error', onError);
      server.listen(portToTry, host, () => {
        server.removeListener('error', onError);
        const addr = server.address();
        if (!addr || typeof addr === 'string') {
          reject(new Error('Failed to determine bound server port'));
          return;
        }
        const boundPort = addr.port;
        const url = `http://127.0.0.1:${boundPort}`;
        resolve({ app, server, host, port: boundPort, url });
      });
    });

  let attemptPort = preferredPort;
  for (let attempt = 0; attempt < 10; attempt++) {
    const started = await bindOnce(attemptPort);
    if (!FETCH_UNSAFE_PORTS.has(started.port)) {
      console.log(`[server] Embedded Express server listening on ${started.host}:${started.port}`);
      return started;
    }
    console.warn(`[server] Ephemeral port ${started.port} is blocked by Fetch/Undici; rebinding.`);
    await new Promise<void>((res) => started.server.close(() => res()));
    attemptPort = 0;
  }

  throw new Error('Could not bind embedded Express server to a Fetch-safe port after 10 attempts.');
}
