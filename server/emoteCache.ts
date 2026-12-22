import fs from 'fs';
import path from 'path';
import type { EmoteProvider, EmoteRecord } from '../src/shared/types.js';

export const DATA_ROOT = path.resolve(process.cwd(), 'data');
export const EMOTE_CACHE_DIR = path.resolve(DATA_ROOT, 'cache', 'emotes');
export const CHANNEL_CACHE_DIR = path.resolve(DATA_ROOT, 'channels');

const MAX_BYTES = Number(process.env.CACHE_MAX_BYTES ?? 512 * 1024 * 1024); // 512 MB default
const MAX_SINGLE_FILE_BYTES = 5 * 1024 * 1024; // 5 MB max per emote
const NEGATIVE_TTL_MS = 5 * 60 * 1000; // 5 min negative cache
const FETCH_TIMEOUT_MS = 4500;
const MAX_RETRIES = 2;
const PREWARM_CONCURRENCY = 6;

const ALLOWED_PROVIDERS = new Set<EmoteProvider>(['7tv', 'bttv', 'ffz', 'twitch']);
const ALLOWED_MIME_TYPES: Record<string, string> = {
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/png': 'png',
  'image/avif': 'avif',
  'image/jpeg': 'jpg',
};
const ALLOWED_EXTS = new Set(['webp', 'gif', 'png', 'avif', 'jpg']);

// Strict per-provider ID validators (prevent SSRF & path traversal)
const ID_REGEX: Record<EmoteProvider, RegExp> = {
  '7tv': /^[a-zA-Z0-9]{10,36}$/,
  bttv: /^[a-fA-F0-9]{12,32}$/,
  ffz: /^[0-9]{1,12}$/,
  twitch: /^[a-zA-Z0-9_-]{1,64}$/,
};

const SIZE_REGEX = /^(1x|2x|3x|4x|1|2|3|4)$/;

export function ensureDataDirs(): void {
  fs.mkdirSync(EMOTE_CACHE_DIR, { recursive: true });
  fs.mkdirSync(CHANNEL_CACHE_DIR, { recursive: true });
}

export function isValidEmoteParams(
  provider: string,
  id: string,
  size: string,
): provider is EmoteProvider {
  if (!ALLOWED_PROVIDERS.has(provider as EmoteProvider)) return false;
  const p = provider as EmoteProvider;
  return ID_REGEX[p].test(id) && SIZE_REGEX.test(size);
}

function normalizeSize(size: string): string {
  return size.endsWith('x') ? size : `${size}x`;
}

function buildUpstreamCandidates(provider: EmoteProvider, id: string, size: string): string[] {
  const norm = normalizeSize(size);
  const num = norm.replace('x', '');
  switch (provider) {
    case '7tv':
      return [
        `https://cdn.7tv.app/emote/${id}/${norm}.webp`,
        `https://cdn.7tv.app/emote/${id}/${norm}.avif`,
        `https://cdn.7tv.app/emote/${id}/${norm}.gif`,
        `https://cdn.7tv.app/emote/${id}/${norm}.png`,
      ];
    case 'bttv':
      return [
        `https://cdn.betterttv.net/emote/${id}/${norm}.webp`,
        `https://cdn.betterttv.net/emote/${id}/${norm}`,
      ];
    case 'ffz':
      return [
        `https://cdn.frankerfacez.com/emote/${id}/${num}`,
        `https://cdn.frankerfacez.com/emote/${id}/animated/${num}.webp`,
      ];
    case 'twitch':
      return [
        `https://static-cdn.jtvnw.net/emoticons/v2/${id}/default/dark/${num}.0`,
        `https://static-cdn.jtvnw.net/emoticons/v2/${id}/static/dark/${num}.0`,
      ];
  }
}

const ALLOWED_UPSTREAM_HOSTS = new Set([
  'cdn.7tv.app',
  'cdn.betterttv.net',
  'cdn.frankerfacez.com',
  'static-cdn.jtvnw.net',
]);

function isSafeUpstreamUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'https:' && ALLOWED_UPSTREAM_HOSTS.has(parsed.hostname);
  } catch {
    return false;
  }
}

export interface CachedAsset {
  filePath: string;
  contentType: string;
  sizeBytes: number;
  fromCache: boolean;
}

interface CacheIndexEntry {
  filePath: string;
  contentType: string;
  sizeBytes: number;
  lastAccess: number;
}

class EmoteDiskCache {
  private index = new Map<string, CacheIndexEntry>();
  private negativeCache = new Map<string, number>(); // key -> expiresAt
  private inFlight = new Map<string, Promise<CachedAsset | null>>();
  private prewarmQueue: Array<{ provider: EmoteProvider; id: string; size: string }> = [];
  private prewarmQueuedSet = new Set<string>();
  private prewarmActive = 0;

  private totalBytes = 0;
  private hits = 0;
  private misses = 0;
  private upstreamErrors = 0;

  constructor() {
    ensureDataDirs();
    this.rebuildIndex();
  }

  private getKey(provider: EmoteProvider, id: string, size: string): string {
    return `${provider}:${id}:${normalizeSize(size)}`;
  }

  private safeFilePath(provider: EmoteProvider, id: string, size: string, ext: string): string {
    if (!ALLOWED_EXTS.has(ext)) {
      throw new Error('Disallowed file extension');
    }
    const providerDir = path.resolve(EMOTE_CACHE_DIR, provider);
    const filename = `${id}_${normalizeSize(size)}.${ext}`;
    const fullPath = path.resolve(providerDir, filename);
    if (!fullPath.startsWith(EMOTE_CACHE_DIR + path.sep)) {
      throw new Error('Resolved path escapes cache directory');
    }
    return fullPath;
  }

  private rebuildIndex(): void {
    this.index.clear();
    this.totalBytes = 0;

    for (const provider of ALLOWED_PROVIDERS) {
      const dir = path.resolve(EMOTE_CACHE_DIR, provider);
      if (!fs.existsSync(dir)) continue;

      let entries: string[] = [];
      try {
        entries = fs.readdirSync(dir);
      } catch {
        continue;
      }

      for (const file of entries) {
        const match = /^([a-zA-Z0-9_-]+)_(1x|2x|3x|4x)\.(webp|gif|png|avif|jpg)$/.exec(file);
        if (!match) continue;
        const [, id, size, ext] = match;
        const fullPath = path.resolve(dir, file);
        if (!fullPath.startsWith(EMOTE_CACHE_DIR + path.sep)) continue;

        try {
          const stat = fs.statSync(fullPath);
          if (!stat.isFile()) continue;
          const contentType = `image/${ext === 'jpg' ? 'jpeg' : ext}`;
          const key = this.getKey(provider, id, size);
          this.index.set(key, {
            filePath: fullPath,
            contentType,
            sizeBytes: stat.size,
            lastAccess: stat.atimeMs || stat.mtimeMs,
          });
          this.totalBytes += stat.size;
        } catch {
          // ignore unreadable file
        }
      }
    }
  }

  async get(provider: EmoteProvider, id: string, size: string): Promise<CachedAsset | null> {
    if (!isValidEmoteParams(provider, id, size)) return null;

    const key = this.getKey(provider, id, size);

    // 1. Hot disk cache hit
    const existing = this.index.get(key);
    if (existing && fs.existsSync(existing.filePath)) {
      existing.lastAccess = Date.now();
      this.hits++;
      return {
        filePath: existing.filePath,
        contentType: existing.contentType,
        sizeBytes: existing.sizeBytes,
        fromCache: true,
      };
    } else if (existing) {
      this.totalBytes = Math.max(0, this.totalBytes - existing.sizeBytes);
      this.index.delete(key);
    }

    // 2. Negative cache check
    const negUntil = this.negativeCache.get(key);
    if (negUntil && negUntil > Date.now()) {
      return null;
    }
    if (negUntil) {
      this.negativeCache.delete(key);
    }

    // 3. Singleflight deduplication
    const pending = this.inFlight.get(key);
    if (pending) {
      this.hits++;
      return pending;
    }

    this.misses++;
    const promise = this.fetchAndStore(provider, id, size, key).finally(() => {
      this.inFlight.delete(key);
    });
    this.inFlight.set(key, promise);
    return promise;
  }

  private async fetchWithRetry(url: string): Promise<Response | null> {
    if (!isSafeUpstreamUrl(url)) return null;

    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
      try {
        const res = await fetch(url, {
          signal: controller.signal,
          redirect: 'manual',
          headers: {
            'User-Agent': 'EmoteRelay-CacheProxy/1.0',
            Accept: 'image/webp,image/avif,image/gif,image/png,*/*;q=0.8',
          },
        });
        clearTimeout(timer);

        // Do not follow arbitrary redirects; only allow same allowlist
        if (res.status >= 300 && res.status < 400) {
          return null;
        }
        if (res.ok) return res;
        if (res.status === 404 || res.status === 410) {
          return null;
        }
        if (attempt < MAX_RETRIES) {
          await new Promise((r) => setTimeout(r, 250 * Math.pow(2, attempt)));
        }
      } catch {
        clearTimeout(timer);
        if (attempt < MAX_RETRIES) {
          await new Promise((r) => setTimeout(r, 250 * Math.pow(2, attempt)));
        }
      }
    }
    return null;
  }

  private async fetchAndStore(
    provider: EmoteProvider,
    id: string,
    size: string,
    key: string,
  ): Promise<CachedAsset | null> {
    const candidates = buildUpstreamCandidates(provider, id, size);

    for (const candidateUrl of candidates) {
      const res = await this.fetchWithRetry(candidateUrl);
      if (!res) continue;

      const rawMime = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      const ext = ALLOWED_MIME_TYPES[rawMime];
      if (!ext) continue;

      const contentLengthHeader = res.headers.get('content-length');
      if (contentLengthHeader && Number(contentLengthHeader) > MAX_SINGLE_FILE_BYTES) {
        continue;
      }

      let arrayBuffer: ArrayBuffer;
      try {
        arrayBuffer = await res.arrayBuffer();
      } catch {
        continue;
      }

      if (arrayBuffer.byteLength === 0 || arrayBuffer.byteLength > MAX_SINGLE_FILE_BYTES) {
        continue;
      }

      const buf = Buffer.from(arrayBuffer);
      const targetPath = this.safeFilePath(provider, id, size, ext);
      const dir = path.dirname(targetPath);
      fs.mkdirSync(dir, { recursive: true });

      const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
      try {
        fs.writeFileSync(tmpPath, buf);
        fs.renameSync(tmpPath, targetPath);
      } catch {
        try {
          if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
        } catch {
          // ignore
        }
        continue;
      }

      const prev = this.index.get(key);
      if (prev) {
        this.totalBytes = Math.max(0, this.totalBytes - prev.sizeBytes);
      }
      this.index.set(key, {
        filePath: targetPath,
        contentType: rawMime,
        sizeBytes: buf.byteLength,
        lastAccess: Date.now(),
      });
      this.totalBytes += buf.byteLength;

      if (this.totalBytes > MAX_BYTES) {
        this.prune(Math.floor(MAX_BYTES * 0.8));
      }

      return {
        filePath: targetPath,
        contentType: rawMime,
        sizeBytes: buf.byteLength,
        fromCache: false,
      };
    }

    this.upstreamErrors++;
    this.negativeCache.set(key, Date.now() + NEGATIVE_TTL_MS);
    return null;
  }

  enqueuePrewarm(emotes: EmoteRecord[], size = '2x'): void {
    // Prioritize channel emotes first
    const ordered = [...emotes].sort((a, b) => (a.scope === b.scope ? 0 : a.scope === 'channel' ? -1 : 1));
    for (const emote of ordered.slice(0, 180)) {
      if (!isValidEmoteParams(emote.provider, emote.id, size)) continue;
      const key = this.getKey(emote.provider, emote.id, size);
      if (this.index.has(key) || this.negativeCache.has(key) || this.prewarmQueuedSet.has(key)) {
        continue;
      }
      this.prewarmQueuedSet.add(key);
      this.prewarmQueue.push({ provider: emote.provider, id: emote.id, size });
    }
    this.pumpPrewarm();
  }

  private pumpPrewarm(): void {
    while (this.prewarmActive < PREWARM_CONCURRENCY && this.prewarmQueue.length > 0) {
      const item = this.prewarmQueue.shift()!;
      const key = this.getKey(item.provider, item.id, item.size);
      this.prewarmActive++;
      this.get(item.provider, item.id, item.size)
        .catch(() => null)
        .finally(() => {
          this.prewarmActive--;
          this.prewarmQueuedSet.delete(key);
          this.pumpPrewarm();
        });
    }
  }

  prune(targetBytes = Math.floor(MAX_BYTES * 0.7)): number {
    const entries = [...this.index.entries()].sort((a, b) => a[1].lastAccess - b[1].lastAccess);
    let removed = 0;
    for (const [key, entry] of entries) {
      if (this.totalBytes <= targetBytes) break;
      try {
        if (fs.existsSync(entry.filePath)) {
          fs.unlinkSync(entry.filePath);
        }
      } catch {
        // ignore
      }
      this.totalBytes = Math.max(0, this.totalBytes - entry.sizeBytes);
      this.index.delete(key);
      removed++;
    }
    return removed;
  }

  clearAll(): number {
    let removed = 0;
    for (const [, entry] of this.index.entries()) {
      try {
        if (fs.existsSync(entry.filePath)) {
          fs.unlinkSync(entry.filePath);
          removed++;
        }
      } catch {
        // ignore
      }
    }
    this.index.clear();
    this.negativeCache.clear();
    this.totalBytes = 0;
    return removed;
  }

  clearNegativeCache(): void {
    this.negativeCache.clear();
  }

  getStats() {
    // Drop expired negative entries from count
    const now = Date.now();
    for (const [k, exp] of this.negativeCache.entries()) {
      if (exp <= now) this.negativeCache.delete(k);
    }

    return {
      totalFiles: this.index.size,
      totalBytes: this.totalBytes,
      maxBytes: MAX_BYTES,
      hits: this.hits,
      misses: this.misses,
      upstreamErrors: this.upstreamErrors,
      negativeCached: this.negativeCache.size,
      inFlight: this.inFlight.size,
      prewarmQueued: this.prewarmQueue.length,
      prewarmActive: this.prewarmActive,
    };
  }
}

export const emoteDiskCache = new EmoteDiskCache();
