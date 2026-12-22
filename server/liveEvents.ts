import crypto from 'crypto';
import type { Response } from 'express';
import WebSocket from 'ws';
import type {
  ChannelEmotesResponse,
  EmoteChangeEvent,
  EmoteProvider,
  EmoteRecord,
  EmoteScope,
} from '../src/shared/types.js';
import { emoteDiskCache } from './emoteCache.js';
import {
  fetchChannelBundle,
  loadChannelSnapshot,
  normalizeBttvEmote,
  normalizeSevenTvEmote,
  sanitizeChannelLogin,
  saveChannelSnapshot,
  type FetchedChannelBundle,
} from './emoteProviders.js';

const CHANNEL_TTL_MS = 10 * 60 * 1000;
const MAX_RECENT_EVENTS = 60;
const FFZ_POLL_MS = 5 * 60 * 1000;

interface ChannelState {
  bundle: FetchedChannelBundle;
  recentEvents: EmoteChangeEvent[];
  subscribers: Set<Response>;
  lastEventAt: number | null;
  sevenTvWs: WebSocket | null;
  sevenTvHeartbeat: NodeJS.Timeout | null;
  sevenTvReconnectTimer: NodeJS.Timeout | null;
  sevenTvConnected: boolean;
  bttvWs: WebSocket | null;
  bttvHeartbeat: NodeJS.Timeout | null;
  bttvReconnectTimer: NodeJS.Timeout | null;
  bttvConnected: boolean;
  ffzPollTimer: NodeJS.Timeout | null;
  refreshing: Promise<FetchedChannelBundle> | null;
}

class LiveEmoteHub {
  private channels = new Map<string, ChannelState>();

  async getOrLoadChannel(rawChannel: string, forceRefresh = false): Promise<ChannelEmotesResponse> {
    const channel = sanitizeChannelLogin(rawChannel);
    if (!channel) {
      throw new Error('Некорректное имя канала Twitch');
    }

    let state = this.channels.get(channel);

    if (!state) {
      const snapshot = loadChannelSnapshot(channel);
      const bundle = snapshot && !forceRefresh ? snapshot : await fetchChannelBundle(channel);
      state = {
        bundle,
        recentEvents: [],
        subscribers: new Set(),
        lastEventAt: null,
        sevenTvWs: null,
        sevenTvHeartbeat: null,
        sevenTvReconnectTimer: null,
        sevenTvConnected: false,
        bttvWs: null,
        bttvHeartbeat: null,
        bttvReconnectTimer: null,
        bttvConnected: false,
        ffzPollTimer: null,
        refreshing: null,
      };
      this.channels.set(channel, state);

      // Start live EventAPI listeners (7TV + BTTV) & FFZ diff polling
      this.ensureRealtimeConnections(state);
      emoteDiskCache.enqueuePrewarm(bundle.emotes, '2x');

      // If loaded from disk snapshot and stale, revalidate in background
      if (snapshot && Date.now() - snapshot.fetchedAt > CHANNEL_TTL_MS && !forceRefresh) {
        this.refreshChannelInBackground(state);
      }
    } else if (forceRefresh || Date.now() - state.bundle.fetchedAt > CHANNEL_TTL_MS) {
      if (forceRefresh) {
        await this.refreshChannelNow(state);
      } else {
        this.refreshChannelInBackground(state);
      }
    }

    return this.toResponse(state);
  }

  private toResponse(state: ChannelState): ChannelEmotesResponse {
    return {
      ...state.bundle,
      recentEvents: state.recentEvents,
      providers: {
        '7tv': {
          ...state.bundle.providers['7tv'],
          wsConnected: state.sevenTvConnected,
        },
        bttv: {
          ...state.bundle.providers.bttv,
          wsConnected: state.bttvConnected,
        },
        ffz: {
          ...state.bundle.providers.ffz,
          wsConnected: false,
        },
      },
    };
  }

  private refreshChannelInBackground(state: ChannelState): void {
    if (state.refreshing) return;
    state.refreshing = this.refreshChannelNow(state)
      .catch(() => state.bundle)
      .finally(() => {
        state.refreshing = null;
      });
  }

  private async refreshChannelNow(state: ChannelState): Promise<FetchedChannelBundle> {
    const prevEmotes = state.bundle.emotes;
    const prevSetId = state.bundle.providers['7tv'].emoteSetId;
    const nextBundle = await fetchChannelBundle(state.bundle.channel);

    // Detect FFZ (and any missed) diffs across refreshes
    this.diffAndEmitProvider(state, 'ffz', prevEmotes, nextBundle.emotes);

    state.bundle = nextBundle;
    emoteDiskCache.enqueuePrewarm(nextBundle.emotes, '2x');

    // Reconnect 7TV WS if emote set ID changed
    if (prevSetId !== nextBundle.providers['7tv'].emoteSetId) {
      this.connectSevenTv(state);
    }
    this.ensureRealtimeConnections(state);
    return nextBundle;
  }

  private diffAndEmitProvider(
    state: ChannelState,
    provider: EmoteProvider,
    prevList: EmoteRecord[],
    nextList: EmoteRecord[],
  ): void {
    const prevMap = new Map<string, EmoteRecord>();
    for (const e of prevList) {
      if (e.provider === provider && e.scope === 'channel') prevMap.set(e.id, e);
    }
    const nextMap = new Map<string, EmoteRecord>();
    for (const e of nextList) {
      if (e.provider === provider && e.scope === 'channel') nextMap.set(e.id, e);
    }

    for (const [id, next] of nextMap) {
      const prev = prevMap.get(id);
      if (!prev) {
        this.recordAndBroadcastEvent(state, {
          eventId: crypto.randomUUID(),
          channel: state.bundle.channel,
          provider,
          type: 'added',
          scope: next.scope,
          emote: next,
          timestamp: Date.now(),
        });
      } else if (prev.name !== next.name) {
        this.recordAndBroadcastEvent(state, {
          eventId: crypto.randomUUID(),
          channel: state.bundle.channel,
          provider,
          type: 'updated',
          scope: next.scope,
          emote: next,
          oldName: prev.name,
          timestamp: Date.now(),
        });
      }
    }

    for (const [id, prev] of prevMap) {
      if (!nextMap.has(id)) {
        this.recordAndBroadcastEvent(state, {
          eventId: crypto.randomUUID(),
          channel: state.bundle.channel,
          provider,
          type: 'removed',
          scope: prev.scope,
          emote: prev,
          timestamp: Date.now(),
        });
      }
    }
  }

  subscribe(channel: string, res: Response): () => void {
    const clean = sanitizeChannelLogin(channel);
    if (!clean) {
      res.end();
      return () => undefined;
    }

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    let state = this.channels.get(clean);
    const sendInit = (s: ChannelState) => {
      s.subscribers.add(res);
      this.writeSse(res, 'sync', {
        channel: s.bundle.channel,
        sevenTvWs: s.sevenTvConnected,
        bttvWs: s.bttvConnected,
        recentEvents: s.recentEvents.slice(0, 15),
        emoteCount: s.bundle.emotes.length,
      });
    };

    if (state) {
      sendInit(state);
    } else {
      this.getOrLoadChannel(clean)
        .then(() => {
          const loaded = this.channels.get(clean);
          if (loaded && !res.writableEnded) sendInit(loaded);
        })
        .catch(() => {
          if (!res.writableEnded) this.writeSse(res, 'error', { message: 'Не удалось загрузить канал' });
        });
    }

    const ping = setInterval(() => {
      if (!res.writableEnded) {
        res.write(': keepalive\n\n');
      }
    }, 20000);

    return () => {
      clearInterval(ping);
      const cur = this.channels.get(clean);
      if (cur) {
        cur.subscribers.delete(res);
      }
    };
  }

  private writeSse(res: Response, event: string, data: unknown): void {
    if (res.writableEnded) return;
    try {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    } catch {
      // ignore closed stream
    }
  }

  private broadcast(state: ChannelState, event: string, data: unknown): void {
    for (const sub of state.subscribers) {
      this.writeSse(sub, event, data);
    }
  }

  private broadcastWsStatus(state: ChannelState): void {
    this.broadcast(state, 'status', {
      sevenTvWs: state.sevenTvConnected,
      bttvWs: state.bttvConnected,
      emoteCount: state.bundle.emotes.length,
    });
  }

  private recordAndBroadcastEvent(state: ChannelState, event: EmoteChangeEvent): void {
    // Deduplicate recent identical event IDs
    if (state.recentEvents.some((e) => e.eventId === event.eventId)) return;

    state.lastEventAt = event.timestamp;
    state.recentEvents.unshift(event);
    if (state.recentEvents.length > MAX_RECENT_EVENTS) {
      state.recentEvents.length = MAX_RECENT_EVENTS;
    }

    if (event.type === 'added' || event.type === 'updated') {
      emoteDiskCache.enqueuePrewarm([event.emote], '2x');
    }

    this.broadcast(state, 'emote_change', event);
  }

  private applyEmoteMutation(
    state: ChannelState,
    provider: EmoteProvider,
    type: 'added' | 'removed' | 'updated',
    emote: EmoteRecord,
    oldName?: string,
    actor?: string,
    simulated = false,
  ): EmoteChangeEvent {
    const idx = state.bundle.emotes.findIndex(
      (e) => e.provider === provider && e.scope === emote.scope && e.id === emote.id,
    );

    if (type === 'added') {
      if (idx >= 0) {
        state.bundle.emotes[idx] = emote;
      } else {
        state.bundle.emotes.unshift(emote);
      }
    } else if (type === 'updated') {
      if (idx >= 0) {
        state.bundle.emotes[idx] = emote;
      } else {
        state.bundle.emotes.unshift(emote);
      }
    } else if (type === 'removed') {
      if (idx >= 0) {
        state.bundle.emotes.splice(idx, 1);
      }
    }

    if (provider !== 'twitch') {
      state.bundle.providers[provider].count = state.bundle.emotes.filter((e) => e.provider === provider).length;
      state.bundle.providers[provider].lastSyncedAt = Date.now();
    }

    if (!simulated) {
      saveChannelSnapshot(state.bundle);
    }

    const event: EmoteChangeEvent = {
      eventId: crypto.randomUUID(),
      channel: state.bundle.channel,
      provider,
      type,
      scope: emote.scope,
      emote,
      oldName,
      actor,
      simulated,
      timestamp: Date.now(),
    };
    this.recordAndBroadcastEvent(state, event);
    return event;
  }

  private ensureRealtimeConnections(state: ChannelState): void {
    if (state.bundle.providers['7tv'].emoteSetId && !state.sevenTvWs && !state.sevenTvReconnectTimer) {
      this.connectSevenTv(state);
    }
    if (state.bundle.twitchId && !state.bttvWs && !state.bttvReconnectTimer) {
      this.connectBttv(state);
    }
    if (!state.ffzPollTimer && state.bundle.twitchId) {
      state.ffzPollTimer = setInterval(() => {
        if (state.subscribers.size > 0) {
          this.refreshChannelInBackground(state);
        }
      }, FFZ_POLL_MS);
    }
  }

  // Real 7TV EventAPI v3 WebSocket (same protocol Chatterino uses)
  private connectSevenTv(state: ChannelState): void {
    if (state.sevenTvReconnectTimer) {
      clearTimeout(state.sevenTvReconnectTimer);
      state.sevenTvReconnectTimer = null;
    }
    if (state.sevenTvHeartbeat) {
      clearInterval(state.sevenTvHeartbeat);
      state.sevenTvHeartbeat = null;
    }
    if (state.sevenTvWs) {
      try {
        state.sevenTvWs.removeAllListeners();
        state.sevenTvWs.close();
      } catch {
        // ignore
      }
      state.sevenTvWs = null;
    }

    const setId = state.bundle.providers['7tv'].emoteSetId;
    if (!setId) return;

    let ws: WebSocket;
    try {
      ws = new WebSocket('wss://events.7tv.io/v3');
    } catch {
      this.scheduleSevenTvReconnect(state);
      return;
    }

    state.sevenTvWs = ws;

    ws.on('open', () => {
      state.sevenTvConnected = true;
      this.broadcastWsStatus(state);

      // Subscribe to emote_set.update for the channel's active 7TV emote set
      const subMsg = {
        op: 35,
        d: {
          type: 'emote_set.update',
          condition: { object_id: setId },
        },
      };
      ws.send(JSON.stringify(subMsg));
    });

    ws.on('message', (raw) => {
      let msg: {
        op?: number;
        d?: {
          heartbeat_interval?: number;
          body?: {
            actor?: { display_name?: string; username?: string };
            pushed?: Array<{ key?: string; value?: { id?: string; name?: string; flags?: number; data?: { id?: string; name?: string; animated?: boolean; flags?: number } } }>;
            pulled?: Array<{ key?: string; old_value?: { id?: string; name?: string; flags?: number; data?: { id?: string; name?: string; animated?: boolean; flags?: number } } }>;
            updated?: Array<{
              key?: string;
              old_value?: { id?: string; name?: string };
              value?: { id?: string; name?: string; flags?: number; data?: { id?: string; name?: string; animated?: boolean; flags?: number } };
            }>;
          };
        };
      };

      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }

      if (msg.op === 1 && msg.d?.heartbeat_interval) {
        if (state.sevenTvHeartbeat) clearInterval(state.sevenTvHeartbeat);
        const interval = Math.max(15000, msg.d.heartbeat_interval);
        state.sevenTvHeartbeat = setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ op: 2 }));
          }
        }, interval);
        return;
      }

      if (msg.op === 4) {
        // Server requested reconnect
        ws.close();
        return;
      }

      if (msg.op !== 0 || !msg.d?.body) return;

      const body = msg.d.body;
      const actor = body.actor?.display_name || body.actor?.username;

      for (const item of body.pushed ?? []) {
        if (!item.value) continue;
        const norm = normalizeSevenTvEmote(item.value, 'channel');
        if (!norm) continue;
        this.applyEmoteMutation(state, '7tv', 'added', norm, undefined, actor);
      }

      for (const item of body.pulled ?? []) {
        if (!item.old_value) continue;
        const norm = normalizeSevenTvEmote(item.old_value, 'channel');
        if (!norm) continue;
        this.applyEmoteMutation(state, '7tv', 'removed', norm, undefined, actor);
      }

      for (const item of body.updated ?? []) {
        if (!item.value) continue;
        const norm = normalizeSevenTvEmote(item.value, 'channel');
        if (!norm) continue;
        this.applyEmoteMutation(state, '7tv', 'updated', norm, item.old_value?.name, actor);
      }
    });

    ws.on('close', () => {
      state.sevenTvConnected = false;
      if (state.sevenTvHeartbeat) {
        clearInterval(state.sevenTvHeartbeat);
        state.sevenTvHeartbeat = null;
      }
      state.sevenTvWs = null;
      this.broadcastWsStatus(state);
      this.scheduleSevenTvReconnect(state);
    });

    ws.on('error', () => {
      // close event handles reconnect
    });
  }

  private scheduleSevenTvReconnect(state: ChannelState): void {
    if (state.sevenTvReconnectTimer) return;
    state.sevenTvReconnectTimer = setTimeout(() => {
      state.sevenTvReconnectTimer = null;
      this.connectSevenTv(state);
    }, 10000);
  }

  // Real BetterTTV EventAPI WebSocket
  private connectBttv(state: ChannelState): void {
    if (state.bttvReconnectTimer) {
      clearTimeout(state.bttvReconnectTimer);
      state.bttvReconnectTimer = null;
    }
    if (state.bttvHeartbeat) {
      clearInterval(state.bttvHeartbeat);
      state.bttvHeartbeat = null;
    }
    if (state.bttvWs) {
      try {
        state.bttvWs.removeAllListeners();
        state.bttvWs.close();
      } catch {
        // ignore
      }
      state.bttvWs = null;
    }

    const twitchId = state.bundle.twitchId;
    if (!twitchId) return;

    let ws: WebSocket;
    try {
      ws = new WebSocket('wss://sockets.betterttv.net/ws');
    } catch {
      this.scheduleBttvReconnect(state);
      return;
    }

    state.bttvWs = ws;

    ws.on('open', () => {
      state.bttvConnected = true;
      this.broadcastWsStatus(state);
      ws.send(JSON.stringify({ name: 'join_channel', data: { name: `twitch:${twitchId}` } }));
      state.bttvHeartbeat = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.ping();
        }
      }, 25000);
    });

    ws.on('message', (raw) => {
      let msg: {
        name?: string;
        data?: {
          emote?: { id?: string; code?: string; imageType?: string; animated?: boolean };
          emoteId?: string;
        };
      };
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }

      if (msg.name === 'emote_create' && msg.data?.emote) {
        const norm = normalizeBttvEmote(msg.data.emote, 'channel');
        if (norm) this.applyEmoteMutation(state, 'bttv', 'added', norm);
      } else if (msg.name === 'emote_update' && msg.data?.emote) {
        const norm = normalizeBttvEmote(msg.data.emote, 'channel');
        if (norm) {
          const prev = state.bundle.emotes.find((e) => e.provider === 'bttv' && e.id === norm.id);
          this.applyEmoteMutation(state, 'bttv', 'updated', norm, prev?.name);
        }
      } else if (msg.name === 'emote_delete' && msg.data?.emoteId) {
        const prev = state.bundle.emotes.find((e) => e.provider === 'bttv' && e.id === msg.data?.emoteId);
        if (prev) {
          this.applyEmoteMutation(state, 'bttv', 'removed', prev);
        }
      }
    });

    ws.on('close', () => {
      state.bttvConnected = false;
      if (state.bttvHeartbeat) {
        clearInterval(state.bttvHeartbeat);
        state.bttvHeartbeat = null;
      }
      state.bttvWs = null;
      this.broadcastWsStatus(state);
      this.scheduleBttvReconnect(state);
    });

    ws.on('error', () => {
      // close event handles reconnect
    });
  }

  private scheduleBttvReconnect(state: ChannelState): void {
    if (state.bttvReconnectTimer) return;
    state.bttvReconnectTimer = setTimeout(() => {
      state.bttvReconnectTimer = null;
      this.connectBttv(state);
    }, 12000);
  }

  // Explicit user-triggered test event through the exact same SSE broadcast pipeline
  async triggerTestEvent(
    rawChannel: string,
    type: 'added' | 'removed' | 'updated',
    provider: EmoteProvider = '7tv',
  ): Promise<EmoteChangeEvent> {
    const clean = sanitizeChannelLogin(rawChannel);
    if (!clean) throw new Error('Некорректное имя канала');

    if (!this.channels.has(clean)) {
      await this.getOrLoadChannel(clean);
    }
    const state = this.channels.get(clean)!;
    const pool = state.bundle.emotes.filter((e) => e.provider === provider);
    const sample = pool[Math.floor(Math.random() * Math.max(1, pool.length))] ?? state.bundle.emotes[0];

    const scope: EmoteScope = 'channel';
    const baseEmote: EmoteRecord = sample
      ? { ...sample, scope, updatedAt: Date.now() }
      : {
          id: provider === 'bttv' ? '5e76d338d6581c3724c0f0b2' : '60ae8f9f0e93a2417b0c2e9a',
          name: 'CATJAM',
          provider,
          scope,
          animated: true,
          zeroWidth: false,
          proxyPath: `/emotes/${provider}/${provider === 'bttv' ? '5e76d338d6581c3724c0f0b2' : '60ae8f9f0e93a2417b0c2e9a'}/2x`,
          updatedAt: Date.now(),
        };

    const testOldName = type === 'updated' ? baseEmote.name : undefined;
    const testEmote: EmoteRecord =
      type === 'updated'
        ? { ...baseEmote, name: `${baseEmote.name}New` }
        : { ...baseEmote };

    const event: EmoteChangeEvent = {
      eventId: crypto.randomUUID(),
      channel: clean,
      provider,
      type,
      scope,
      emote: testEmote,
      oldName: testOldName,
      actor: 'Тест (ручной запуск)',
      simulated: true,
      timestamp: Date.now(),
    };

    this.recordAndBroadcastEvent(state, event);
    return event;
  }

  getWatchedChannelStats() {
    return [...this.channels.values()].map((s) => ({
      channel: s.bundle.channel,
      twitchId: s.bundle.twitchId,
      emoteCount: s.bundle.emotes.length,
      subscribers: s.subscribers.size,
      sevenTvWs: s.sevenTvConnected,
      bttvWs: s.bttvConnected,
      lastEventAt: s.lastEventAt,
    }));
  }
}

export const liveEmoteHub = new LiveEmoteHub();
