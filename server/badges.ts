import fs from 'fs';
import path from 'path';
import type { BadgeRecord, ChannelBadgesResponse } from '../src/shared/types.js';
import { DATA_ROOT, ensureDataDirs } from './emoteCache.js';
import { resolveTwitchUser, sanitizeChannelLogin } from './emoteProviders.js';

const BADGE_CACHE_DIR = path.resolve(DATA_ROOT, 'cache', 'badges');
const BADGE_META_DIR = path.resolve(DATA_ROOT, 'badges');

const UUID_REGEX = /^[0-9a-fA-F-]{32,40}$/;
const SIZE_REGEX = /^(1|2|3)$/;
const ALLOWED_MIME: Record<string, string> = {
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/jpeg': 'jpg',
};
const MAX_BADGE_BYTES = 2 * 1024 * 1024; // 2 MB
const FETCH_TIMEOUT_MS = 5000;
const GLOBAL_TTL_MS = 60 * 60 * 1000; // 1 hour
const CHANNEL_TTL_MS = 30 * 60 * 1000; // 30 min
const NEGATIVE_TTL_MS = 5 * 60 * 1000;

function ensureBadgeDirs(): void {
  ensureDataDirs();
  fs.mkdirSync(BADGE_CACHE_DIR, { recursive: true });
  fs.mkdirSync(BADGE_META_DIR, { recursive: true });
}

export function isValidBadgeParams(uuid: string, size: string): boolean {
  return UUID_REGEX.test(uuid) && SIZE_REGEX.test(size);
}

function extractBadgeUuid(rawUrl: string | undefined): string | null {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' || parsed.hostname !== 'static-cdn.jtvnw.net') {
      return null;
    }
    const match = /^\/badges\/v1\/([0-9a-fA-F-]{32,40})\/[123]$/.exec(parsed.pathname);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

interface IvrBadgeSet {
  set_id?: string;
  versions?: Array<{
    id?: string;
    title?: string;
    description?: string;
    image_url_1x?: string;
    image_url_2x?: string;
    image_url_4x?: string;
  }>;
}

function normalizeBadgeSets(sets: IvrBadgeSet[] | null | undefined, scope: 'global' | 'channel'): BadgeRecord[] {
  if (!Array.isArray(sets)) return [];
  const out: BadgeRecord[] = [];
  for (const set of sets) {
    const setId = set.set_id?.trim();
    if (!setId) continue;
    for (const ver of set.versions ?? []) {
      const version = ver.id?.trim();
      if (!version) continue;
      const uuid =
        extractBadgeUuid(ver.image_url_2x) ||
        extractBadgeUuid(ver.image_url_1x) ||
        extractBadgeUuid(ver.image_url_4x);
      if (!uuid) continue;
      out.push({
        key: `${setId}/${version}`,
        setId,
        version,
        title: ver.title || ver.description || setId,
        scope,
        uuid,
        proxyPath: `/badges/${uuid}/2`,
      });
    }
  }
  return out;
}

async function fetchJson<T>(url: string): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'EmoteRelay-CacheProxy/1.0',
        Accept: 'application/json',
      },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

export interface CachedBadgeFile {
  filePath: string;
  contentType: string;
  fromCache: boolean;
}

class BadgeCacheService {
  private globalBadges: { fetchedAt: number; badges: BadgeRecord[] } | null = null;
  private channelBadges = new Map<string, { fetchedAt: number; badges: BadgeRecord[] }>();
  private fileIndex = new Map<string, { filePath: string; contentType: string }>();
  private inFlight = new Map<string, Promise<CachedBadgeFile | null>>();
  private negativeCache = new Map<string, number>();

  constructor() {
    ensureBadgeDirs();
    this.rebuildFileIndex();
    this.loadGlobalSnapshot();
  }

  private rebuildFileIndex(): void {
    try {
      const files = fs.readdirSync(BADGE_CACHE_DIR);
      for (const file of files) {
        const match = /^([0-9a-fA-F-]{32,40})_(1|2|3)\.(png|webp|gif|jpg)$/.exec(file);
        if (!match) continue;
        const [, uuid, size, ext] = match;
        const fullPath = path.resolve(BADGE_CACHE_DIR, file);
        if (!fullPath.startsWith(BADGE_CACHE_DIR + path.sep)) continue;
        this.fileIndex.set(`${uuid}:${size}`, {
          filePath: fullPath,
          contentType: `image/${ext === 'jpg' ? 'jpeg' : ext}`,
        });
      }
    } catch {
      // ignore
    }
  }

  private loadGlobalSnapshot(): void {
    try {
      const file = path.resolve(BADGE_META_DIR, 'global.json');
      if (!fs.existsSync(file)) return;
      const parsed = JSON.parse(fs.readFileSync(file, 'utf-8')) as {
        fetchedAt: number;
        badges: BadgeRecord[];
      };
      if (Array.isArray(parsed.badges)) {
        this.globalBadges = parsed;
      }
    } catch {
      // ignore
    }
  }

  private saveSnapshot(name: string, payload: unknown): void {
    try {
      const file = path.resolve(BADGE_META_DIR, `${name}.json`);
      if (!file.startsWith(BADGE_META_DIR + path.sep)) return;
      const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(payload), 'utf-8');
      fs.renameSync(tmp, file);
    } catch {
      // ignore
    }
  }

  async getGlobalBadges(): Promise<BadgeRecord[]> {
    if (this.globalBadges && Date.now() - this.globalBadges.fetchedAt < GLOBAL_TTL_MS) {
      return this.globalBadges.badges;
    }

    try {
      const sets = await fetchJson<IvrBadgeSet[]>('https://api.ivr.fi/v2/twitch/badges/global');
      const badges = normalizeBadgeSets(sets, 'global');
      if (badges.length > 0) {
        this.globalBadges = { fetchedAt: Date.now(), badges };
        this.saveSnapshot('global', this.globalBadges);
      }
      return this.globalBadges?.badges ?? badges;
    } catch {
      return this.globalBadges?.badges ?? [];
    }
  }

  async getChannelBadges(rawChannel: string): Promise<ChannelBadgesResponse> {
    const clean = sanitizeChannelLogin(rawChannel);
    if (!clean) {
      throw new Error('Некорректное имя канала Twitch');
    }

    const global = await this.getGlobalBadges();
    const cached = this.channelBadges.get(clean);
    if (cached && Date.now() - cached.fetchedAt < CHANNEL_TTL_MS) {
      return {
        channel: clean,
        fetchedAt: cached.fetchedAt,
        global,
        channelBadges: cached.badges,
      };
    }

    let channelBadges: BadgeRecord[] = cached?.badges ?? [];
    try {
      const user = await resolveTwitchUser(clean);
      const url = user?.id
        ? `https://api.ivr.fi/v2/twitch/badges/channel?id=${encodeURIComponent(user.id)}`
        : `https://api.ivr.fi/v2/twitch/badges/channel?login=${encodeURIComponent(clean)}`;
      const sets = await fetchJson<IvrBadgeSet[]>(url);
      channelBadges = normalizeBadgeSets(sets, 'channel');
      const record = { fetchedAt: Date.now(), badges: channelBadges };
      this.channelBadges.set(clean, record);
      this.saveSnapshot(clean, record);
    } catch {
      // Load disk snapshot fallback if present
      if (channelBadges.length === 0) {
        try {
          const snapPath = path.resolve(BADGE_META_DIR, `${clean}.json`);
          if (snapPath.startsWith(BADGE_META_DIR + path.sep) && fs.existsSync(snapPath)) {
            const snap = JSON.parse(fs.readFileSync(snapPath, 'utf-8')) as {
              fetchedAt: number;
              badges: BadgeRecord[];
            };
            if (Array.isArray(snap.badges)) {
              channelBadges = snap.badges;
              this.channelBadges.set(clean, snap);
            }
          }
        } catch {
          // ignore
        }
      }
    }

    return {
      channel: clean,
      fetchedAt: Date.now(),
      global,
      channelBadges,
    };
  }

  async getBadgeAsset(uuid: string, size: string): Promise<CachedBadgeFile | null> {
    if (!isValidBadgeParams(uuid, size)) return null;
    const key = `${uuid}:${size}`;

    const existing = this.fileIndex.get(key);
    if (existing && fs.existsSync(existing.filePath)) {
      return { ...existing, fromCache: true };
    }

    const negUntil = this.negativeCache.get(key);
    if (negUntil && negUntil > Date.now()) return null;

    const pending = this.inFlight.get(key);
    if (pending) return pending;

    const promise = this.fetchAndSaveAsset(uuid, size, key).finally(() => {
      this.inFlight.delete(key);
    });
    this.inFlight.set(key, promise);
    return promise;
  }

  private async fetchAndSaveAsset(
    uuid: string,
    size: string,
    key: string,
  ): Promise<CachedBadgeFile | null> {
    const upstreamUrl = `https://static-cdn.jtvnw.net/badges/v1/${uuid}/${size}`;

    for (let attempt = 0; attempt < 2; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
      try {
        const res = await fetch(upstreamUrl, {
          signal: controller.signal,
          redirect: 'manual',
          headers: {
            'User-Agent': 'EmoteRelay-CacheProxy/1.0',
            Accept: 'image/png,image/webp,image/gif,*/*;q=0.8',
          },
        });
        clearTimeout(timer);

        if (res.status >= 300 && res.status < 400) break;
        if (res.status === 404 || res.status === 410) {
          this.negativeCache.set(key, Date.now() + NEGATIVE_TTL_MS);
          return null;
        }
        if (!res.ok) continue;

        const rawMime = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
        const ext = ALLOWED_MIME[rawMime];
        if (!ext) continue;

        const lenHeader = res.headers.get('content-length');
        if (lenHeader && Number(lenHeader) > MAX_BADGE_BYTES) continue;

        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.byteLength === 0 || buf.byteLength > MAX_BADGE_BYTES) continue;

        const targetPath = path.resolve(BADGE_CACHE_DIR, `${uuid}_${size}.${ext}`);
        if (!targetPath.startsWith(BADGE_CACHE_DIR + path.sep)) return null;

        const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
        fs.writeFileSync(tmpPath, buf);
        fs.renameSync(tmpPath, targetPath);

        this.fileIndex.set(key, { filePath: targetPath, contentType: rawMime });
        return { filePath: targetPath, contentType: rawMime, fromCache: false };
      } catch {
        clearTimeout(timer);
      }
    }

    this.negativeCache.set(key, Date.now() + NEGATIVE_TTL_MS);
    return null;
  }
}

export const badgeCache = new BadgeCacheService();
