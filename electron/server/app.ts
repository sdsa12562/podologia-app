import cors from 'cors';
import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import appointmentsRoutes from './routes/appointments';
import authRoutes from './routes/auth';
import billingRoutes from './routes/billing';
import documentsRoutes from './routes/documents';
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
export function startEmbeddedServer(options: ServerOptions = {}): Promise<StartedServer> {
  const host = options.host ?? '127.0.0.1';
  const preferredPort = options.port ?? 3456;
  const app = createExpressApp(options.staticDir);

  return new Promise((resolve, reject) => {
    const server = http.createServer(app);

    const onError = (err: NodeJS.ErrnoException) => {
      if (err.code === 'EADDRINUSE' && preferredPort !== 0) {
        console.warn(`[server] Port ${preferredPort} is in use; binding to an ephemeral port.`);
        server.listen(0, host);
      } else {
        reject(err);
      }
    };

    server.once('error', onError);
    server.listen(preferredPort, host, () => {
      server.removeListener('error', onError);
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('Failed to determine bound server port'));
        return;
      }
      const boundPort = addr.port;
      const url = `http://127.0.0.1:${boundPort}`;
      console.log(`[server] Embedded Express server listening on ${host}:${boundPort}`);
      resolve({ app, server, host, port: boundPort, url });
    });
  });
}
