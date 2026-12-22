import fs from 'fs';
import path from 'path';
import type { EmoteRecord, EmoteScope, ProviderSyncState } from '../src/shared/types.js';
import { CHANNEL_CACHE_DIR, ensureDataDirs } from './emoteCache.js';

const REQUEST_TIMEOUT_MS = 6500;
const GLOBAL_CACHE_TTL_MS = 20 * 60 * 1000;

export interface FetchedChannelBundle {
  channel: string;
  twitchId: string | null;
  displayName: string;
  fetchedAt: number;
  stale: boolean;
  emotes: EmoteRecord[];
  providers: {
    '7tv': ProviderSyncState;
    bttv: ProviderSyncState;
    ffz: ProviderSyncState;
  };
  warnings: string[];
}

export function sanitizeChannelLogin(raw: string): string | null {
  const cleaned = raw.trim().toLowerCase().replace(/^#/, '');
  if (!/^[a-z0-9_]{2,32}$/.test(cleaned)) return null;
  return cleaned;
}

async function fetchJson<T>(url: string): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'EmoteRelay-CacheProxy/1.0',
        Accept: 'application/json',
      },
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchText(url: string): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'EmoteRelay-CacheProxy/1.0',
        Accept: 'text/plain',
      },
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    return (await res.text()).trim();
  } finally {
    clearTimeout(timer);
  }
}

export async function resolveTwitchUser(login: string): Promise<{ id: string; displayName: string } | null> {
  // Primary: api.ivr.fi (read-only public Twitch metadata used by Chatterino)
  try {
    const data = await fetchJson<Array<{ id?: string; displayName?: string; login?: string }>>(
      `https://api.ivr.fi/v2/twitch/user?login=${encodeURIComponent(login)}`,
    );
    const first = Array.isArray(data) ? data[0] : null;
    if (first?.id && /^\d+$/.test(first.id)) {
      return {
        id: first.id,
        displayName: first.displayName || first.login || login,
      };
    }
  } catch {
    // Fallback below
  }

  // Fallback: decapi.me
  try {
    const text = await fetchText(`https://decapi.me/twitch/id/${encodeURIComponent(login)}`);
    if (/^\d+$/.test(text)) {
      return { id: text, displayName: login };
    }
  } catch {
    // ignore
  }

  return null;
}

interface SevenTvEmoteItem {
  id?: string;
  name?: string;
  flags?: number;
  data?: {
    id?: string;
    name?: string;
    animated?: boolean;
    flags?: number;
    host?: {
      url?: string;
      files?: Array<{ name?: string; width?: number; height?: number }>;
    };
  };
}

interface SevenTvSetResponse {
  id?: string;
  emotes?: SevenTvEmoteItem[];
}

interface SevenTvUserResponse {
  emote_set?: SevenTvSetResponse | null;
}

export function normalizeSevenTvEmote(item: SevenTvEmoteItem, scope: EmoteScope): EmoteRecord | null {
  const id = item.id || item.data?.id;
  const name = item.name || item.data?.name;
  if (!id || !name || !/^[a-zA-Z0-9]{10,36}$/.test(id)) return null;

  const flags = (item.flags ?? 0) | (item.data?.flags ?? 0);
  const zeroWidth = (flags & 1) === 1 || (item.data?.flags === 256);
  const file = item.data?.host?.files?.find((f) => f.name?.startsWith('2x'));

  return {
    id,
    name,
    provider: '7tv',
    scope,
    animated: Boolean(item.data?.animated),
    zeroWidth,
    proxyPath: `/emotes/7tv/${id}/2x`,
    width: file?.width,
    height: file?.height,
    updatedAt: Date.now(),
  };
}

interface BttvEmoteItem {
  id?: string;
  code?: string;
  imageType?: string;
  animated?: boolean;
}

interface BttvUserResponse {
  channelEmotes?: BttvEmoteItem[];
  sharedEmotes?: BttvEmoteItem[];
}

export function normalizeBttvEmote(item: BttvEmoteItem, scope: EmoteScope): EmoteRecord | null {
  if (!item.id || !item.code || !/^[a-fA-F0-9]{12,32}$/.test(item.id)) return null;
  const zeroWidthCodes = new Set(['cvMask', 'SoSnowy', 'IceCold', 'SantaHat', 'TopHat', 'ReinDeer', 'CandyCane', 'cvHazmat']);
  return {
    id: item.id,
    name: item.code,
    provider: 'bttv',
    scope,
    animated: Boolean(item.animated || item.imageType === 'gif'),
    zeroWidth: zeroWidthCodes.has(item.code),
    proxyPath: `/emotes/bttv/${item.id}/2x`,
    updatedAt: Date.now(),
  };
}

interface FfzEmoticon {
  id?: number;
  name?: string;
  width?: number;
  height?: number;
  animated?: Record<string, string> | null;
}

interface FfzGlobalResponse {
  default_sets?: number[];
  sets?: Record<string, { emoticons?: FfzEmoticon[] }>;
}

interface FfzRoomResponse {
  room?: { set?: number };
  sets?: Record<string, { emoticons?: FfzEmoticon[] }>;
}

function normalizeFfzEmote(item: FfzEmoticon, scope: EmoteScope): EmoteRecord | null {
  if (!item.id || !item.name) return null;
  const idStr = String(item.id);
  if (!/^[0-9]{1,12}$/.test(idStr)) return null;
  return {
    id: idStr,
    name: item.name,
    provider: 'ffz',
    scope,
    animated: Boolean(item.animated),
    zeroWidth: false,
    proxyPath: `/emotes/ffz/${idStr}/2x`,
    width: item.width,
    height: item.height,
    updatedAt: Date.now(),
  };
}

let globalCache: {
  fetchedAt: number;
  sevenTvGlobalSetId: string | null;
  sevenTv: EmoteRecord[];
  bttv: EmoteRecord[];
  ffz: EmoteRecord[];
} | null = null;

export async function fetchGlobalEmotes(force = false) {
  if (!force && globalCache && Date.now() - globalCache.fetchedAt < GLOBAL_CACHE_TTL_MS) {
    return globalCache;
  }

  const prev = globalCache;
  const sevenTvGlobal: EmoteRecord[] = [];
  let sevenTvGlobalSetId: string | null = prev?.sevenTvGlobalSetId ?? null;
  const bttvGlobal: EmoteRecord[] = [];
  const ffzGlobal: EmoteRecord[] = [];

  await Promise.allSettled([
    (async () => {
      const data = await fetchJson<SevenTvSetResponse>('https://7tv.io/v3/emote-sets/global');
      if (data.id) sevenTvGlobalSetId = data.id;
      for (const item of data.emotes ?? []) {
        const norm = normalizeSevenTvEmote(item, 'global');
        if (norm) sevenTvGlobal.push(norm);
      }
    })(),
    (async () => {
      const data = await fetchJson<BttvEmoteItem[]>('https://api.betterttv.net/3/cached/emotes/global');
      for (const item of data ?? []) {
        const norm = normalizeBttvEmote(item, 'global');
        if (norm) bttvGlobal.push(norm);
      }
    })(),
    (async () => {
      const data = await fetchJson<FfzGlobalResponse>('https://api.frankerfacez.com/v1/set/global');
      const setIds = data.default_sets ?? Object.keys(data.sets ?? {}).map(Number);
      for (const sid of setIds) {
        for (const item of data.sets?.[String(sid)]?.emoticons ?? []) {
          const norm = normalizeFfzEmote(item, 'global');
          if (norm) ffzGlobal.push(norm);
        }
      }
    })(),
  ]);

  globalCache = {
    fetchedAt: Date.now(),
    sevenTvGlobalSetId,
    sevenTv: sevenTvGlobal.length > 0 ? sevenTvGlobal : prev?.sevenTv ?? [],
    bttv: bttvGlobal.length > 0 ? bttvGlobal : prev?.bttv ?? [],
    ffz: ffzGlobal.length > 0 ? ffzGlobal : prev?.ffz ?? [],
  };

  return globalCache;
}

function getChannelSnapshotPath(channel: string): string {
  const safe = sanitizeChannelLogin(channel);
  if (!safe) throw new Error('Invalid channel name');
  const full = path.resolve(CHANNEL_CACHE_DIR, `${safe}.json`);
  if (!full.startsWith(CHANNEL_CACHE_DIR + path.sep)) {
    throw new Error('Snapshot path escapes directory');
  }
  return full;
}

export function loadChannelSnapshot(channel: string): FetchedChannelBundle | null {
  ensureDataDirs();
  try {
    const file = getChannelSnapshotPath(channel);
    if (!fs.existsSync(file)) return null;
    const raw = fs.readFileSync(file, 'utf-8');
    return JSON.parse(raw) as FetchedChannelBundle;
  } catch {
    return null;
  }
}

export function saveChannelSnapshot(bundle: FetchedChannelBundle): void {
  ensureDataDirs();
  try {
    const file = getChannelSnapshotPath(bundle.channel);
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(bundle), 'utf-8');
    fs.renameSync(tmp, file);
  } catch {
    // ignore snapshot write errors
  }
}

export async function fetchChannelBundle(channel: string): Promise<FetchedChannelBundle> {
  const clean = sanitizeChannelLogin(channel);
  if (!clean) {
    throw new Error('Некорректное имя канала Twitch');
  }

  const prevSnapshot = loadChannelSnapshot(clean);
  const warnings: string[] = [];
  const globals = await fetchGlobalEmotes();
  const user = await resolveTwitchUser(clean);

  const twitchId = user?.id ?? prevSnapshot?.twitchId ?? null;
  const displayName = user?.displayName ?? prevSnapshot?.displayName ?? clean;

  if (!twitchId) {
    warnings.push(`Не удалось определить Twitch ID для канала ${clean}; загружены только глобальные смайлы.`);
  }

  let sevenTvChannel: EmoteRecord[] = [];
  let sevenTvSetId: string | null = prevSnapshot?.providers['7tv'].emoteSetId ?? null;
  let bttvChannel: EmoteRecord[] = [];
  let ffzChannel: EmoteRecord[] = [];

  const providers: FetchedChannelBundle['providers'] = {
    '7tv': { status: 'idle', count: 0, lastSyncedAt: null, emoteSetId: sevenTvSetId },
    bttv: { status: 'idle', count: 0, lastSyncedAt: null },
    ffz: { status: 'idle', count: 0, lastSyncedAt: null },
  };

  if (twitchId) {
    const [r7tv, rbttv, rffz] = await Promise.allSettled([
      fetchJson<SevenTvUserResponse>(`https://7tv.io/v3/users/twitch/${twitchId}`),
      fetchJson<BttvUserResponse>(`https://api.betterttv.net/3/cached/users/twitch/${twitchId}`),
      fetchJson<FfzRoomResponse>(`https://api.frankerfacez.com/v1/room/id/${twitchId}`),
    ]);

    // 7TV
    if (r7tv.status === 'fulfilled') {
      sevenTvSetId = r7tv.value.emote_set?.id ?? null;
      for (const item of r7tv.value.emote_set?.emotes ?? []) {
        const norm = normalizeSevenTvEmote(item, 'channel');
        if (norm) sevenTvChannel.push(norm);
      }
      providers['7tv'] = {
        status: 'ok',
        count: sevenTvChannel.length + globals.sevenTv.length,
        lastSyncedAt: Date.now(),
        emoteSetId: sevenTvSetId,
      };
    } else {
      const prev7 = prevSnapshot?.emotes.filter((e) => e.provider === '7tv' && e.scope === 'channel') ?? [];
      sevenTvChannel = prev7;
      providers['7tv'] = {
        status: prev7.length > 0 ? 'stale' : 'error',
        count: prev7.length + globals.sevenTv.length,
        lastSyncedAt: prevSnapshot?.providers['7tv'].lastSyncedAt ?? null,
        error: r7tv.reason instanceof Error ? r7tv.reason.message : '7TV недоступен',
        emoteSetId: sevenTvSetId,
      };
      warnings.push('7TV API временно недоступен — показаны кешированные данные.');
    }

    // BTTV
    if (rbttv.status === 'fulfilled') {
      for (const item of [...(rbttv.value.channelEmotes ?? []), ...(rbttv.value.sharedEmotes ?? [])]) {
        const norm = normalizeBttvEmote(item, 'channel');
        if (norm) bttvChannel.push(norm);
      }
      providers.bttv = {
        status: 'ok',
        count: bttvChannel.length + globals.bttv.length,
        lastSyncedAt: Date.now(),
      };
    } else {
      const prevB = prevSnapshot?.emotes.filter((e) => e.provider === 'bttv' && e.scope === 'channel') ?? [];
      bttvChannel = prevB;
      providers.bttv = {
        status: prevB.length > 0 ? 'stale' : 'error',
        count: prevB.length + globals.bttv.length,
        lastSyncedAt: prevSnapshot?.providers.bttv.lastSyncedAt ?? null,
        error: rbttv.reason instanceof Error ? rbttv.reason.message : 'BTTV недоступен',
      };
      warnings.push('BTTV API временно недоступен — показаны кешированные данные.');
    }

    // FFZ
    if (rffz.status === 'fulfilled') {
      const roomSet = rffz.value.room?.set;
      const sets = rffz.value.sets ?? {};
      const items = roomSet && sets[String(roomSet)] ? sets[String(roomSet)].emoticons ?? [] : [];
      for (const item of items) {
        const norm = normalizeFfzEmote(item, 'channel');
        if (norm) ffzChannel.push(norm);
      }
      providers.ffz = {
        status: 'ok',
        count: ffzChannel.length + globals.ffz.length,
        lastSyncedAt: Date.now(),
      };
    } else {
      const prevF = prevSnapshot?.emotes.filter((e) => e.provider === 'ffz' && e.scope === 'channel') ?? [];
      ffzChannel = prevF;
      providers.ffz = {
        status: prevF.length > 0 ? 'stale' : 'error',
        count: prevF.length + globals.ffz.length,
        lastSyncedAt: prevSnapshot?.providers.ffz.lastSyncedAt ?? null,
        error: rffz.reason instanceof Error ? rffz.reason.message : 'FFZ недоступен',
      };
      warnings.push('FFZ API временно недоступен — показаны кешированные данные.');
    }
  } else {
    providers['7tv'] = {
      status: globals.sevenTv.length > 0 ? 'stale' : 'error',
      count: globals.sevenTv.length,
      lastSyncedAt: globals.fetchedAt,
      emoteSetId: null,
    };
    providers.bttv = {
      status: globals.bttv.length > 0 ? 'stale' : 'error',
      count: globals.bttv.length,
      lastSyncedAt: globals.fetchedAt,
    };
    providers.ffz = {
      status: globals.ffz.length > 0 ? 'stale' : 'error',
      count: globals.ffz.length,
      lastSyncedAt: globals.fetchedAt,
    };
  }

  // Deduplicate by provider+scope+name (channel emotes override global with same name)
  const merged = [
    ...sevenTvChannel,
    ...bttvChannel,
    ...ffzChannel,
    ...globals.sevenTv,
    ...globals.bttv,
    ...globals.ffz,
  ];

  const stale =
    providers['7tv'].status === 'stale' ||
    providers.bttv.status === 'stale' ||
    providers.ffz.status === 'stale';

  const bundle: FetchedChannelBundle = {
    channel: clean,
    twitchId,
    displayName,
    fetchedAt: Date.now(),
    stale,
    emotes: merged,
    providers,
    warnings,
  };

  if (merged.length > 0) {
    saveChannelSnapshot(bundle);
  }

  return bundle;
}
