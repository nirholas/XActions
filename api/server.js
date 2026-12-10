// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import rateLimit from 'express-rate-limit';
import morgan from 'morgan';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer } from 'http';
import dotenv from 'dotenv';

// dotenv 17+ prints an "injected env" line on every load; keep it out of test output.
dotenv.config({ quiet: process.env.NODE_ENV === 'test' });

// Process-level safety net. A Puppeteer page crash or a rejected promise inside a
// background job must not take the whole API down with it: log it, keep serving.
process.on('unhandledRejection', (reason) => {
  const detail = reason instanceof Error ? (reason.stack || reason.message) : String(reason);
  console.error(`❌ Unhandled promise rejection (server kept running): ${detail}`);
});
process.on('uncaughtException', (error) => {
  console.error(`❌ Uncaught exception (server kept running): ${error?.stack || error}`);
});

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// A missing JWT_SECRET is not a warning. Session tokens, OAuth state values and license
// signatures are all derived from it, so serving without one means serving tokens anyone
// can forge. Refuse to boot instead. A crash loop in the platform dashboard is a
// configuration error an operator can see; a running server with a guessable signing key
// is one nobody sees until it is used.
if (process.env.NODE_ENV === 'production') {
  const required = ['DATABASE_URL', 'JWT_SECRET'];
  const missing = required.filter(key => !process.env[key]);
  const placeholder = process.env.JWT_SECRET?.includes('change-this');

  if (missing.length > 0 || placeholder) {
    if (missing.length > 0) {
      console.error(`❌ Missing required environment variables: ${missing.join(', ')}`);
    }
    if (placeholder) {
      console.error('❌ JWT_SECRET is still the placeholder value from .env.example.');
    }
    console.error('❌ Generate one with `openssl rand -hex 32` and set it on the service.');
    console.error('❌ Refusing to start: tokens signed with a default key can be forged.');
    process.exit(1);
  }

  if (!isStrongJwtSecret(process.env.JWT_SECRET)) {
    console.warn(
      `⚠️  JWT_SECRET is shorter than ${MIN_JWT_SECRET_LENGTH} characters, below the 256 bits HS256 expects. ` +
        'Rotate it with `openssl rand -hex 32` (existing sessions will need to sign in again).'
    );
  }
}

import { isStrongJwtSecret, MIN_JWT_SECRET_LENGTH } from './utils/secrets.js';
import authRoutes from './routes/auth.js';
import userRoutes from './routes/user.js';
import operationRoutes from './routes/operations.js';
import twitterRoutes from './routes/twitter.js';
import sessionAuthRoutes from './routes/session-auth.js';
import licenseRoutes from './routes/license.js';
import adminRoutes from './routes/admin.js';
import webhookRoutes from './routes/webhooks.js';
import billingRoutes from './routes/billing.js';
// AI API routes - modular structure optimized for AI agent consumption
import aiRoutes from './routes/ai/index.js';
// Feature routes - comprehensive X/Twitter feature coverage
import profileRoutes from './routes/profile.js';
import postingRoutes from './routes/posting.js';
import engagementRoutes from './routes/engagement.js';
import discoveryRoutes from './routes/discovery.js';
import messagesRoutes from './routes/messages.js';
import bookmarksRoutes from './routes/bookmarks.js';
import creatorRoutes from './routes/creator.js';
import spacesRoutes from './routes/spaces.js';
import settingsRoutes from './routes/settings.js';
import streamRoutes from './routes/streams.js';
import automationsRoutes from './routes/automations.js';
import analyticsRoutes from './routes/analytics.js';
import workflowRoutes, { startWorkflowTriggers } from './routes/workflows.js';
import agentRoutes from './routes/agent.js';
import portabilityRoutes from './routes/portability.js';
import graphRoutes from './routes/graph.js';
import threadRoutes from './routes/thread.js';
import unfollowersRoutes from './routes/unfollowers.js';
import videoRoutes from './routes/video.js';
// Competitive feature routes (09-A through 09-P)
import historyRoutes from './routes/history.js';
import scheduleRoutes from './routes/schedule.js';
import crmRoutes from './routes/crm.js';
import datasetsRoutes from './routes/datasets.js';
import notificationsRoutes from './routes/notifications.js';
import teamsRoutes from './routes/teams.js';
import optimizerRoutes from './routes/optimizer.js';
import { startScheduler } from './services/unfollowerScheduler.js';
import { startJobQueueLifecycle } from './services/jobQueue.js';
import { isEntryPoint as isEntryPointModule } from '../src/utils/entryPoint.js';
import { initializeSocketIO } from './realtime/socketHandler.js';
import { initializeLicensing, brandingMiddleware } from './services/licensing.js';

// Plugin system
import { initializePlugins, getPluginRoutes } from '../src/plugins/index.js';

// Optional: x402 micropayment support for remote AI API (disabled by default)
import { x402Middleware, x402HealthCheck, x402Pricing } from './middleware/x402.js';
import scriptsRoutes from './routes/scripts.js';
import a2aRoutes from './routes/a2a.js';
import askRoutes from './routes/ask.js';
import chatRoutes from './routes/chat.js';
import aiDetectorMiddleware from './middleware/ai-detector.js';
import { validateConfig as validateX402Config } from './config/x402-config.js';
import { generateSpec as generateOpenAPISpec, generateWellKnown as generateX402WellKnown } from './openapi.js';

// 42 is the answer to life, the universe, and everything
// But 3001 is the answer to local development
const PORT = process.env.PORT || 3001;

/**
 * The Express 'trust proxy' value for this environment, or false.
 * @param {Record<string, string|undefined>} env
 * @returns {number|string|false}
 */
export function resolveTrustProxy(env) {
  const explicit = env.TRUST_PROXY?.trim();
  if (explicit) {
    if (/^(false|0|off|no)$/i.test(explicit)) return false;
    return /^\d+$/.test(explicit) ? Number(explicit) : explicit;
  }
  return env.FLY_APP_NAME || env.RAILWAY_ENVIRONMENT || env.RENDER ? 1 : false;
}

/** Static files that change rarely and only ever look stale, never break. */
const SLOW_CHANGING_ASSET = /\.(png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf|otf|mp4|webm)$/i;

/**
 * The Cache-Control header for a static file. None of them is content-hashed,
 * so none is cached as immutable: scripts, styles, HTML and data revalidate
 * after five minutes, images, fonts and video after a day.
 *
 * @param {string} filePath
 * @returns {string}
 */
export function staticCacheControl(filePath) {
  return SLOW_CHANGING_ASSET.test(filePath)
    ? 'public, max-age=86400'
    : 'public, max-age=300, must-revalidate';
}

/**
 * Build the Express app, its HTTP server, and the Socket.io instance without
 * binding a port. `npm start` calls `start()` below; tests and embedders call
 * this directly so nothing listens, no scheduler runs, and no telemetry fires.
 *
 * @param {object} [options]
 * @param {boolean} [options.rateLimiting=true] - Mount the per-IP rate limiters.
 *   Contract tests walk every route from one client and turn them off.
 * @returns {{ app: import('express').Express, httpServer: import('http').Server, io: import('socket.io').Server }}
 */
export function createApp({ rateLimiting = true } = {}) {
  const app = express();

  // Client IPs behind a proxy. Without this, every request behind Fly,
  // Railway, Render or Cloudflare carries the proxy's IP, so the rate limits
  // apply to the whole site at once and one caller can lock everyone out of
  // login. Trusting a proxy that is not there is the opposite risk: a caller
  // could set X-Forwarded-For and pick their own IP, and with it their own
  // rate-limit bucket. So it is on only when the operator says how many
  // proxies sit in front (TRUST_PROXY, a hop count or an Express trust value)
  // or the app runs on a platform known to put exactly one in front.
  const trustProxy = resolveTrustProxy(process.env);
  if (trustProxy !== false) app.set('trust proxy', trustProxy);
  const httpServer = createServer(app);

  // Initialize Socket.io for real-time browser-to-browser communication
  const io = initializeSocketIO(httpServer);

  // Make io accessible to routes (for analytics alerts, etc.)
  app.set('io', io);

  // Expose globally so job queue workers (separate process) can emit events
  global.io = io;

  // Security middleware - allow inline scripts for dashboard pages
  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", "'unsafe-inline'", "https://cdn.socket.io", "https://cdn.jsdelivr.net"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", "data:", "https:"],
        connectSrc: ["'self'", "wss:", "https:", ...(process.env.NODE_ENV !== 'production' ? ["http://localhost:*"] : [])],
        fontSrc: ["'self'", "https:", "data:"],
        objectSrc: ["'none'"],
        frameSrc: ["'self'"]
      }
    }
  }));

  // Gzip/brotli compression — reduces HTML/JSON response size ~70%
  // Skip compression on auth endpoints to mitigate BREACH attacks on token responses
  app.use(compression({
    level: 6,
    threshold: 1024,
    filter: (req, res) => {
      if (req.path.startsWith('/api/auth') || req.path.startsWith('/api/session')) {
        return false;
      }
      return compression.filter(req, res);
    }
  }));

  app.use(cors({
    origin: process.env.NODE_ENV === 'production'
      ? ['https://xactions.app', process.env.FRONTEND_URL].filter(Boolean)
      : (process.env.DEV_ORIGINS || 'http://localhost:3000,http://localhost:3001,http://localhost:5173').split(','),
    credentials: true
  }));

  if (rateLimiting) {
    // Rate limiting
    const limiter = rateLimit({
      windowMs: 15 * 60 * 1000, // 15 minutes
      max: 100 // limit each IP to 100 requests per windowMs
    });
    app.use('/api/', limiter);

    // Stricter rate limit for auth endpoints
    const authLimiter = rateLimit({
      windowMs: 15 * 60 * 1000, // 15 minutes
      max: 10, // Only 10 login/register attempts per 15 min
      message: { error: 'Too many attempts, please try again later' }
    });
    app.use('/api/auth/login', authLimiter);
    app.use('/api/auth/register', authLimiter);
    app.use('/api/auth/refresh', authLimiter);
    app.use('/api/twitter/login', authLimiter);

    // Rate limit agent start/stop — resource-intensive operations
    const agentLimiter = rateLimit({
      windowMs: 15 * 60 * 1000,
      max: 5,
      message: { error: 'Too many agent control requests, please try again later' }
    });
    app.use('/api/agent/start', agentLimiter);
    app.use('/api/agent/stop', agentLimiter);

    // Stricter rate limits for expensive/resource-intensive operations
    const heavyLimiter = rateLimit({
      windowMs: 15 * 60 * 1000,
      max: 10,
      message: { error: 'Too many requests for this resource, please try again later' }
    });
    app.use('/api/graph', heavyLimiter);
    app.use('/api/operations', heavyLimiter);
    app.use('/api/crm', heavyLimiter);

    const analyticsLimiter = rateLimit({
      windowMs: 15 * 60 * 1000,
      max: 30,
      message: { error: 'Too many analytics requests, please try again later' }
    });
    app.use('/api/analytics', analyticsLimiter);
  }

  // Logging — use custom format that redacts Authorization header
  morgan.token('safe-referrer', (req) => {
    const ref = req.headers.referer || req.headers.referrer || '-';
    // Strip any token query params from referrer
    try {
      const url = new URL(ref, 'http://localhost');
      url.searchParams.delete('token');
      url.searchParams.delete('access_token');
      return url.pathname + url.search;
    } catch { return '-'; }
  });
  // The access log is skipped under the test runner, where the contract suite
  // alone makes about 600 requests and the log buried real failures.
  app.use(morgan(':remote-addr - :remote-user [:date[clf]] ":method :url HTTP/:http-version" :status :res[content-length] ":safe-referrer" ":user-agent"', {
    skip: () => process.env.NODE_ENV === 'test',
  }));

  // Body parsing — skip JSON parsing for Stripe webhooks (needs raw body for signature verification)
  app.use((req, res, next) => {
    if (req.originalUrl === '/webhooks/stripe') return next();
    // A chat question carries the attached posts it is about (up to a 24K
    // token budget, ~100 KB); every other route keeps the 10 KB limit.
    const limit = req.originalUrl.split('?')[0] === '/api/chat' ? '256kb' : '10kb';
    express.json({ limit })(req, res, next);
  });
  app.use(express.urlencoded({ extended: true, limit: '10kb' }));
  // Express 5's parsers leave req.body undefined when none of them ran (no body,
  // or another content type); handlers read fields off it, as they could on 4.
  app.use((req, res, next) => {
    req.body ??= {};
    next();
  });

  // AI Agent Detection - adds req.isAI and req.agentType
  app.use(aiDetectorMiddleware);

  // Optional x402 micropayment middleware (only active if X402_PAY_TO_ADDRESS is set)
  app.use(x402Middleware);

  // Health check
  app.get('/health', (req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
  });

  app.get('/api/health', (req, res) => {
    res.json({ status: 'ok', service: 'xactions-api', timestamp: new Date().toISOString() });
  });

  // SEO files - robots.txt, sitemap.xml, manifest.json
  app.get('/robots.txt', (req, res) => {
    res.type('text/plain').sendFile(path.join(__dirname, '../public/robots.txt'));
  });

  app.get('/sitemap.xml', (req, res) => {
    res.type('application/xml').sendFile(path.join(__dirname, '../public/sitemap.xml'));
  });

  app.get('/manifest.json', (req, res) => {
    res.type('application/manifest+json').sendFile(path.join(__dirname, '../public/manifest.json'));
  });

  // LLM discovery files — https://llmstxt.org
  app.get('/llms.txt', (req, res) => {
    res.type('text/plain').sendFile(path.join(__dirname, '../llms.txt'));
  });

  app.get('/llms-full.txt', (req, res) => {
    res.type('text/plain').sendFile(path.join(__dirname, '../llms-full.txt'));
  });

  // x402 discovery endpoints — public, allow any origin so x402scan and agents can crawl
  const openCors = { origin: '*', methods: ['GET', 'OPTIONS'] };
  app.options('/openapi.json', cors(openCors));
  app.get('/openapi.json', cors(openCors), (req, res) => {
    res.type('application/json').json(generateOpenAPISpec());
  });

  app.options('/.well-known/x402', cors(openCors));
  app.get('/.well-known/x402', cors(openCors), (req, res) => {
    res.type('application/json').json(generateX402WellKnown());
  });

  // AI API endpoints
  app.get('/api/ai/health', x402HealthCheck);
  app.get('/api/ai/pricing', x402Pricing);
  app.use('/api/ai', aiRoutes);
  app.use('/api/scripts', scriptsRoutes);
  app.use('/api/a2a', a2aRoutes);
  app.use('/api/ask', askRoutes); // Ask XActions: docs-grounded answers over the free LLM chain
  app.use('/api/chat', chatRoutes); // XActions Chat: questions about attached X accounts and posts

  // Static files. Nothing under public/ or dashboard/ is content-hashed:
  // /js/sidebar.js keeps its name across every deploy. A year of `immutable`
  // meant a returning visitor kept last year's script and images against this
  // year's HTML and API, with no way to reach them short of renaming the file.
  // Scripts, styles, HTML and data files are cached for five minutes and then
  // revalidated against the ETag; images, fonts and video change rarely and
  // are only ever stale-looking, not broken, so they get a day. Matches
  // dashboard/_headers. If a build step ever emits hashed filenames, give that
  // path the year-long immutable rule and nothing else.
  const staticOptions = {
    maxAge: '5m',
    etag: true,
    lastModified: true,
    setHeaders: (res, filePath) => {
      res.setHeader('Cache-Control', staticCacheControl(filePath));
    },
  };
  app.use(express.static(path.join(__dirname, '../public'), staticOptions));
  app.use(express.static(path.join(__dirname, '../dashboard'), staticOptions));

  // Branding middleware - injects "Powered by XActions" if no license
  app.use(brandingMiddleware());

  // Routes
  app.use('/webhooks', webhookRoutes); // Receive payment & Stripe webhook notifications
  app.use('/api/billing', billingRoutes); // Stripe subscription management
  app.use('/api/auth', authRoutes);
  app.use('/api/user', userRoutes);
  app.use('/api/operations', operationRoutes);
  app.use('/api/twitter', twitterRoutes);
  app.use('/api/session', sessionAuthRoutes);
  app.use('/api/license', licenseRoutes);
  app.use('/api/admin', adminRoutes);
  // Feature routes
  app.use('/api/profile', profileRoutes);
  app.use('/api/posting', postingRoutes);
  app.use('/api/engagement', engagementRoutes);
  app.use('/api/discovery', discoveryRoutes);
  app.use('/api/messages', messagesRoutes);
  app.use('/api/bookmarks', bookmarksRoutes);
  app.use('/api/creator', creatorRoutes);
  app.use('/api/spaces', spacesRoutes);
  app.use('/api/settings', settingsRoutes);
  app.use('/api/workflows', workflowRoutes);
  app.use('/api/analytics', analyticsRoutes);
  app.use('/api/portability', portabilityRoutes);
  app.use('/api/graph', graphRoutes);
  app.use('/api/unfollowers', unfollowersRoutes);
  app.use('/api/thread', threadRoutes);
  app.use('/api/video', videoRoutes);
  app.use('/api/agent', agentRoutes);
  // Competitive feature routes (09-A through 09-P)
  app.use('/api/analytics', historyRoutes); // history, growth, overlap endpoints augment existing analytics
  app.use('/api/schedule', scheduleRoutes);
  app.use('/api/crm', crmRoutes);
  app.use('/api/datasets', datasetsRoutes);
  app.use('/api/notifications', notificationsRoutes);
  app.use('/api/teams', teamsRoutes);
  app.use('/api/optimizer', optimizerRoutes);

  app.use('/api/automations', automationsRoutes);
  app.use('/api/streams', streamRoutes);

  // Dashboard routes
  // '/' serves the main dashboard — login.html is at /login
  // Auth check happens client-side (config.js requireAuth)
  app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, '../dashboard/index.html'));
  });

  app.get('/dashboard', (req, res) => {
    res.redirect('/');
  });

  app.get('/pricing', (req, res) => {
    res.redirect('/api/billing/plans');
  });

  app.get('/docs', (req, res) => {
    res.sendFile(path.join(__dirname, '../dashboard/docs/index.html'));
  });
  app.get('/graph', (req, res) => {
    res.sendFile(path.join(__dirname, '../dashboard/graph.html'));
  });
  // Documentation sub-pages — serves 167 auto-generated SEO pages
  const docsBasePath = path.resolve(__dirname, '../dashboard/docs');

  function serveSafeDoc(filePath, res) {
    const resolved = path.resolve(filePath);
    if (!resolved.startsWith(docsBasePath)) {
      return res.status(403).json({ error: 'Access denied' });
    }
    res.sendFile(resolved, (err) => {
      if (err) {
        res.status(404).sendFile(path.join(__dirname, '../dashboard/404.html'));
      }
    });
  }

  // 3-level paths: /docs/guides/developer/:slug
  app.get('/docs/:section/:subsection/:slug', (req, res) => {
    const section = req.params.section.replace(/[^a-zA-Z0-9-]/g, '');
    const subsection = req.params.subsection.replace(/[^a-zA-Z0-9-]/g, '');
    const slug = req.params.slug.replace(/[^a-zA-Z0-9-_]/g, '');
    serveSafeDoc(path.join(docsBasePath, section, subsection, `${slug}.html`), res);
  });
  // 2-level paths: /docs/guides/:slug, /docs/skills/:slug, /docs/tutorials/:slug, etc.
  app.get('/docs/:section/:slug', (req, res) => {
    const section = req.params.section.replace(/[^a-zA-Z0-9-]/g, '');
    const slug = req.params.slug.replace(/[^a-zA-Z0-9-_]/g, '');
    serveSafeDoc(path.join(docsBasePath, section, `${slug}.html`), res);
  });

  // Flat docs: /docs/:slug (71 pages from docs/examples/*.md)
  app.get('/docs/:slug', (req, res) => {
    const slug = req.params.slug.replace(/[^a-zA-Z0-9-]/g, '');
    serveSafeDoc(path.join(docsBasePath, `${slug}.html`), res);
  });

  app.get('/features', (req, res) => {
    res.sendFile(path.join(__dirname, '../dashboard/features.html'));
  });

  app.get('/about', (req, res) => {
    res.sendFile(path.join(__dirname, '../dashboard/about.html'));
  });

  app.get('/faq', (req, res) => {
    res.sendFile(path.join(__dirname, '../dashboard/faq.html'));
  });

  app.get('/mcp', (req, res) => {
    res.sendFile(path.join(__dirname, '../dashboard/mcp.html'));
  });

  app.get('/ai', (req, res) => {
    res.sendFile(path.join(__dirname, '../dashboard/ai.html'));
  });

  app.get('/ai-api', (req, res) => {
    res.sendFile(path.join(__dirname, '../dashboard/ai-api.html'));
  });

  app.get('/privacy', (req, res) => {
    res.sendFile(path.join(__dirname, '../dashboard/privacy.html'));
  });

  app.get('/terms', (req, res) => {
    res.sendFile(path.join(__dirname, '../dashboard/terms.html'));
  });

  app.get('/login', (req, res) => {
    res.sendFile(path.join(__dirname, '../dashboard/login.html'));
  });

  app.get('/run', (req, res) => {
    res.sendFile(path.join(__dirname, '../dashboard/run.html'));
  });

  app.get('/tutorials', (req, res) => {
    res.sendFile(path.join(__dirname, '../dashboard/tutorials.html'));
  });

  // Tutorials subdirectory
  app.get('/tutorials/:page', (req, res) => {
    const page = req.params.page.replace(/[^a-zA-Z0-9-]/g, ''); // Sanitize
    const filePath = path.join(__dirname, `../dashboard/tutorials/${page}.html`);
    res.sendFile(filePath, (err) => {
      if (err) {
        res.sendFile(path.join(__dirname, '../dashboard/404.html'));
      }
    });
  });

  app.get('/scripts', (req, res) => {
    res.sendFile(path.join(__dirname, '../dashboard/scripts/index.html'));
  });

  // Scripts subdirectory — individual script pages
  app.get('/scripts/:slug', (req, res) => {
    const slug = req.params.slug.replace(/[^a-zA-Z0-9-]/g, '');
    const filePath = path.join(__dirname, `../dashboard/scripts/${slug}.html`);
    res.sendFile(filePath, (err) => {
      if (err) {
        res.sendFile(path.join(__dirname, '../dashboard/404.html'));
      }
    });
  });

  app.get('/admin', (req, res) => {
    res.sendFile(path.join(__dirname, '../dashboard/admin.html'));
  });

  app.get('/analytics', (req, res) => {
    res.sendFile(path.join(__dirname, '../dashboard/analytics.html'));
  });

  app.get('/automations', (req, res) => {
    res.sendFile(path.join(__dirname, '../dashboard/automations.html'));
  });

  app.get('/agent', (req, res) => {
    res.sendFile(path.join(__dirname, '../dashboard/agent.html'));
  });

  app.get('/monitor', (req, res) => {
    res.sendFile(path.join(__dirname, '../dashboard/monitor.html'));
  });

  app.get('/unfollowers', (req, res) => {
    res.sendFile(path.join(__dirname, '../dashboard/unfollowers.html'));
  });

  app.get('/workflows', (req, res) => {
    res.sendFile(path.join(__dirname, '../dashboard/workflows.html'));
  });

  app.get('/thread', (req, res) => {
    res.sendFile(path.join(__dirname, '../dashboard/thread.html'));
  });

  // SEO-friendly thread URL: /thread/1234567890
  app.get('/thread/:tweetId', (req, res) => {
    res.sendFile(path.join(__dirname, '../dashboard/thread.html'));
  });

  app.get('/video', (req, res) => {
    res.sendFile(path.join(__dirname, '../dashboard/video.html'));
  });

  app.get('/analytics-dashboard', (req, res) => {
    res.sendFile(path.join(__dirname, '../dashboard/analytics-dashboard.html'));
  });

  app.get('/calendar', (req, res) => {
    res.sendFile(path.join(__dirname, '../dashboard/calendar.html'));
  });

  app.get('/thread-composer', (req, res) => {
    res.sendFile(path.join(__dirname, '../dashboard/thread-composer.html'));
  });

  app.get('/team', (req, res) => {
    res.sendFile(path.join(__dirname, '../dashboard/team.html'));
  });

  app.get('/price-correlation', (req, res) => {
    res.sendFile(path.join(__dirname, '../dashboard/price-correlation.html'));
  });

  // Error handling middleware — never expose stack traces or internal details in production
  app.use((err, req, res, next) => {
    console.error('❌ Unhandled error:', err.message);
    if (process.env.NODE_ENV !== 'production') {
      console.error(err.stack);
    }
    const status = err.status || 500;
    res.status(status).json({
      error: {
        message: status >= 500 && process.env.NODE_ENV === 'production'
          ? 'Internal server error'
          : err.message || 'Internal server error',
        status
      }
    });
  });

  // 404 handler
  app.use((req, res) => {
    res.status(404).json({ error: 'Route not found' });
  });

  return { app, httpServer, io };
}

// Plugin routes — mounted under /api/plugins/<plugin-name>/
function mountPluginRoutes(app) {
  const routes = getPluginRoutes();
  for (const route of routes) {
    const pluginName = route._plugin || 'unknown';
    const mountPath = `/api/plugins/${pluginName}${route.path}`;
    const method = (route.method || 'get').toLowerCase();
    if (typeof app[method] === 'function' && typeof route.handler === 'function') {
      app[method](mountPath, route.handler);
    }
  }
}

/**
 * Boot the API: build the app, bind the port, then run the post-listen setup
 * (plugins, x402 config check, licensing, unfollower scheduler).
 */
export function start() {
  const { app, httpServer, io } = createApp();
  startJobQueueLifecycle();
  // Use httpServer instead of app.listen for Socket.io support
  httpServer.listen(PORT, async () => {
    console.log(`🚀 XActions API Server running on port ${PORT}`);
    console.log(`🔌 WebSocket server ready for real-time connections`);
    console.log(`📊 Environment: ${process.env.NODE_ENV || 'development'}`);
  
    // Initialize plugin system and mount plugin routes
    try {
      const pluginCount = await initializePlugins();
      if (pluginCount > 0) {
        mountPluginRoutes(app);
        console.log(`📦 Plugins loaded: ${pluginCount}`);
      }
    } catch (error) {
      console.warn('⚠️  Plugin system initialization warning:', error.message);
    }
  
    // Optional: Validate x402 micropayment config (only relevant if self-hosting with payments)
    try {
      const x402Validation = validateX402Config(false);
      if (x402Validation.valid) {
        console.log(`  ├─ x402 micropayments: enabled`);
      } else if (process.env.NODE_ENV === 'production' && x402Validation.errors.length > 0) {
        // Fail loudly: paid routes will answer 500 until X402_PAY_TO_ADDRESS is set.
        console.error('❌ x402 micropayments: DISABLED (configuration error)');
        x402Validation.errors.forEach((e) => console.error(`   • ${e}`));
      }
      // Otherwise skip quietly: x402 is optional
    } catch (error) {
      // x402 is optional — don't crash if not configured
      if (process.env.DEBUG) console.warn('x402 config:', error.message);
    }
  
    // Initialize licensing and telemetry
    await initializeLicensing();

    // Start unfollower auto-scan scheduler
    startScheduler(io);

    // Workflow triggers live in memory; restore the stored ones
    startWorkflowTriggers().catch((error) => console.warn('⚠️  Workflow triggers not restored:', error.message));
  });

  return { app, httpServer, io };
}

// Listen only when this file is the entry point (`npm start`, `npm run dev`).
// Importing it (tests, embedders) yields `createApp()` with nothing bound.
const isEntryPoint = isEntryPointModule(import.meta.url);
const app = isEntryPoint ? start().app : null;

export default app;
