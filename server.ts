import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import fs from 'fs';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import type { EmoteProvider } from './src/shared/types.js';
import { badgeCache, isValidBadgeParams } from './server/badges.js';
import { emoteDiskCache, ensureDataDirs, isValidEmoteParams } from './server/emoteCache.js';
import { sanitizeChannelLogin } from './server/emoteProviders.js';
import { liveEmoteHub } from './server/liveEvents.js';

const PORT = Number(process.env.PORT ?? 3000);
const STARTED_AT = Date.now();
const isProd = process.env.NODE_ENV === 'production';

// Lightweight in-memory sliding-window rate limiter for API mutations/refreshes
const rateBuckets = new Map<string, { count: number; resetAt: number }>();
function checkRateLimit(key: string, maxPerMin: number): boolean {
  const now = Date.now();
  const bucket = rateBuckets.get(key);
  if (!bucket || bucket.resetAt < now) {
    rateBuckets.set(key, { count: 1, resetAt: now + 60_000 });
    return true;
  }
  if (bucket.count >= maxPerMin) return false;
  bucket.count++;
  return true;
}

function getClientIp(req: Request): string {
  const cfIp = req.headers['cf-connecting-ip'];
  if (typeof cfIp === 'string' && cfIp.trim()) return cfIp.trim();
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) return forwarded.split(',')[0].trim();
  return req.socket.remoteAddress || 'unknown';
}

async function startServer() {
  ensureDataDirs();

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use(express.json({ limit: '64kb' }));

  // Basic security headers (keeps OBS/iframe preview working)
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });

  // Healthcheck for Docker / Cloudflare Tunnel
  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true, uptimeSeconds: Math.floor((Date.now() - STARTED_AT) / 1000) });
  });

  // Strict allowlisted emote proxy & disk cache
  // Route: /emotes/:provider/:id/:size  (NO arbitrary ?url= open proxy!)
  app.get('/emotes/:provider/:id/:size', async (req: Request, res: Response) => {
    const { provider, id, size } = req.params;
    if (!isValidEmoteParams(provider, id, size)) {
      res.status(400).json({ error: 'Недопустимые параметры смайлика' });
      return;
    }

    try {
      const asset = await emoteDiskCache.get(provider, id, size);
      if (!asset) {
        res.setHeader('Cache-Control', 'public, max-age=120');
        res.status(404).end();
        return;
      }

      res.setHeader('Content-Type', asset.contentType);
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      res.setHeader('X-Emote-Cache', asset.fromCache ? 'HIT' : 'MISS');
      res.sendFile(asset.filePath);
    } catch {
      res.status(502).end();
    }
  });

  // Strict allowlisted Twitch badge proxy & disk cache
  app.get('/badges/:uuid/:size', async (req: Request, res: Response) => {
    const { uuid, size } = req.params;
    if (!isValidBadgeParams(uuid, size)) {
      res.status(400).json({ error: 'Недопустимые параметры значка' });
      return;
    }

    try {
      const asset = await badgeCache.getBadgeAsset(uuid, size);
      if (!asset) {
        res.setHeader('Cache-Control', 'public, max-age=120');
        res.status(404).end();
        return;
      }

      res.setHeader('Content-Type', asset.contentType);
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      res.setHeader('X-Badge-Cache', asset.fromCache ? 'HIT' : 'MISS');
      res.sendFile(asset.filePath);
    } catch {
      res.status(502).end();
    }
  });

  // Channel & global Twitch user badges mapping
  app.get('/api/channels/:channel/badges', async (req: Request, res: Response) => {
    const clean = sanitizeChannelLogin(req.params.channel);
    if (!clean) {
      res.status(400).json({ error: 'Некорректное имя канала Twitch' });
      return;
    }

    try {
      const payload = await badgeCache.getChannelBadges(clean);
      res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=1800');
      res.json(payload);
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Ошибка загрузки значков канала',
      });
    }
  });

  // Channel emotes bundle (metadata + provider states + recent live events)
  app.get('/api/channels/:channel/emotes', async (req: Request, res: Response) => {
    const clean = sanitizeChannelLogin(req.params.channel);
    if (!clean) {
      res.status(400).json({ error: 'Некорректное имя канала Twitch' });
      return;
    }

    try {
      const bundle = await liveEmoteHub.getOrLoadChannel(clean, false);
      res.setHeader('Cache-Control', 'public, max-age=20, stale-while-revalidate=300');
      res.json(bundle);
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Ошибка загрузки смайликов канала',
      });
    }
  });

  // Force refresh channel metadata & re-warm missing images
  app.post('/api/channels/:channel/refresh', async (req: Request, res: Response) => {
    const clean = sanitizeChannelLogin(req.params.channel);
    if (!clean) {
      res.status(400).json({ error: 'Некорректное имя канала Twitch' });
      return;
    }

    if (!checkRateLimit(`refresh:${getClientIp(req)}`, 12)) {
      res.status(429).json({ error: 'Слишком частые обновления. Подождите минуту.' });
      return;
    }

    try {
      emoteDiskCache.clearNegativeCache();
      const bundle = await liveEmoteHub.getOrLoadChannel(clean, true);
      res.json(bundle);
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Не удалось обновить канал',
      });
    }
  });

  // Real-time SSE stream for emote add/rename/remove events (7TV EventAPI + BTTV EventAPI + FFZ diffs)
  app.get('/api/channels/:channel/events', (req: Request, res: Response) => {
    const clean = sanitizeChannelLogin(req.params.channel);
    if (!clean) {
      res.status(400).json({ error: 'Некорректное имя канала Twitch' });
      return;
    }

    const unsubscribe = liveEmoteHub.subscribe(clean, res);
    req.on('close', unsubscribe);
  });

  // Manual test event (explicitly triggered by user to verify Chatterino-style live update pipeline)
  app.post('/api/channels/:channel/test-event', async (req: Request, res: Response) => {
    const clean = sanitizeChannelLogin(req.params.channel);
    if (!clean) {
      res.status(400).json({ error: 'Некорректное имя канала Twitch' });
      return;
    }

    const rawType = String(req.body?.type ?? 'added');
    const type = ['added', 'removed', 'updated'].includes(rawType)
      ? (rawType as 'added' | 'removed' | 'updated')
      : 'added';
    const rawProvider = String(req.body?.provider ?? '7tv');
    const provider = ['7tv', 'bttv', 'ffz'].includes(rawProvider)
      ? (rawProvider as EmoteProvider)
      : '7tv';

    try {
      const event = await liveEmoteHub.triggerTestEvent(clean, type, provider);
      res.json({ ok: true, event });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Не удалось отправить тестовое событие',
      });
    }
  });

  // Cache stats & management
  app.get('/api/cache/stats', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ...emoteDiskCache.getStats(),
      watchedChannels: liveEmoteHub.getWatchedChannelStats(),
      uptimeSeconds: Math.floor((Date.now() - STARTED_AT) / 1000),
    });
  });

  app.post('/api/cache/prune', (req: Request, res: Response) => {
    if (!checkRateLimit(`cache:${getClientIp(req)}`, 10)) {
      res.status(429).json({ error: 'Слишком много запросов очистки' });
      return;
    }
    const mode = req.body?.mode === 'all' ? 'all' : 'negative';
    if (mode === 'all') {
      const removed = emoteDiskCache.clearAll();
      res.json({ ok: true, removed });
    } else {
      emoteDiskCache.clearNegativeCache();
      res.json({ ok: true, removed: 0 });
    }
  });

  // Explicit 404 for unmatched API and emote proxy routes (never fall through to SPA HTML)
  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'Маршрут не найден' });
  });
  app.use('/emotes', (_req: Request, res: Response) => {
    res.status(404).end();
  });
  app.use('/badges', (_req: Request, res: Response) => {
    res.status(404).end();
  });

  // Frontend mounting: Vite middleware in dev, dist static + SPA fallback in prod
  if (!isProd) {
    if (process.env.DISABLE_HMR === undefined) {
      process.env.DISABLE_HMR = 'true';
    }
    // In Vite 8 middlewareMode with HMR disabled, @vite/client still attempts
    // to connect to ws://<host>:24678. Serve a clean WS-free shim preserving CSS updates.
    app.get('/@vite/client', (_req: Request, res: Response) => {
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.send(`
const sheetsMap = new Map();
const linkSheetsMap = new Map();
if (typeof document !== "undefined") {
  document.querySelectorAll("style[data-vite-dev-id]").forEach((el) => {
    sheetsMap.set(el.getAttribute("data-vite-dev-id"), el);
  });
  document.querySelectorAll('link[rel="stylesheet"][data-vite-dev-id]').forEach((el) => {
    linkSheetsMap.set(el.getAttribute("data-vite-dev-id"), el);
  });
}
let lastInsertedStyle;
export function updateStyle(id, content) {
  if (linkSheetsMap.has(id)) return;
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement("style");
    style.setAttribute("type", "text/css");
    style.setAttribute("data-vite-dev-id", id);
    style.textContent = content;
    if (!lastInsertedStyle) {
      document.head.appendChild(style);
      setTimeout(() => { lastInsertedStyle = undefined; }, 0);
    } else {
      lastInsertedStyle.insertAdjacentElement("afterend", style);
    }
    lastInsertedStyle = style;
  } else if (style.textContent !== content) {
    style.textContent = content;
  }
  sheetsMap.set(id, style);
}
export function removeStyle(id) {
  if (linkSheetsMap.has(id)) {
    document.querySelectorAll('link[rel="stylesheet"][data-vite-dev-id="' + CSS.escape(id) + '"]').forEach((el) => el.remove());
    linkSheetsMap.delete(id);
  }
  const style = sheetsMap.get(id);
  if (style) {
    style.remove();
    sheetsMap.delete(id);
  }
}
export function createHotContext() {
  return {
    data: {},
    accept() {},
    acceptExports() {},
    dispose() {},
    prune() {},
    invalidate() {},
    on() {},
    off() {},
    send() {},
  };
}
export function injectQuery(url, queryToInject) {
  if (url[0] !== "." && url[0] !== "/") return url;
  const pathname = url.replace(/[?#].*$/, "");
  const { search, hash } = new URL(url, "http://vite.dev");
  return pathname + "?" + queryToInject + (search ? "&" + search.slice(1) : "") + (hash || "");
}
export class ErrorOverlay {}
`);
    });
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    const srcAssets = path.resolve(distDir, 'src', 'assets');
    if (fs.existsSync(srcAssets)) {
      app.use('/src/assets', express.static(srcAssets, { maxAge: '7d' }));
    }
    app.use(express.static(distDir, { index: false }));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.resolve(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`EmoteRelay server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start EmoteRelay server:', err);
  process.exit(1);
});
