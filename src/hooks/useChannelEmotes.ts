import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ChannelEmotesResponse,
  EmoteChangeEvent,
  EmoteRecord,
  OverlayConfig,
} from '../shared/types';

interface UseChannelEmotesOptions {
  channel: string;
  onEmoteEvent?: (event: EmoteChangeEvent) => void;
}

export function useChannelEmotes({ channel, onEmoteEvent }: UseChannelEmotesOptions) {
  const [data, setData] = useState<ChannelEmotesResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sseConnected, setSseConnected] = useState(false);
  const [wsStatus, setWsStatus] = useState<{ sevenTvWs: boolean; bttvWs: boolean }>({
    sevenTvWs: false,
    bttvWs: false,
  });

  const onEventRef = useRef(onEmoteEvent);
  onEventRef.current = onEmoteEvent;

  const cleanChannel = channel.trim().toLowerCase().replace(/^#/, '');

  const fetchChannel = useCallback(async (force = false) => {
    if (!/^[a-z0-9_]{2,32}$/.test(cleanChannel)) return;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(
        force
          ? `/api/channels/${encodeURIComponent(cleanChannel)}/refresh`
          : `/api/channels/${encodeURIComponent(cleanChannel)}/emotes`,
        { method: force ? 'POST' : 'GET' },
      );
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || `HTTP ${res.status}`);
      }
      const json = (await res.json()) as ChannelEmotesResponse;
      setData(json);
      setWsStatus({
        sevenTvWs: Boolean(json.providers['7tv'].wsConnected),
        bttvWs: Boolean(json.providers.bttv.wsConnected),
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка загрузки смайликов');
    } finally {
      setLoading(false);
    }
  }, [cleanChannel]);

  // Initial load + SSE real-time delta stream
  useEffect(() => {
    if (!/^[a-z0-9_]{2,32}$/.test(cleanChannel)) return;

    fetchChannel(false);

    const es = new EventSource(`/api/channels/${encodeURIComponent(cleanChannel)}/events`);

    es.onopen = () => {
      setSseConnected(true);
    };

    es.addEventListener('sync', (raw) => {
      try {
        const payload = JSON.parse((raw as MessageEvent).data) as {
          sevenTvWs: boolean;
          bttvWs: boolean;
          recentEvents?: EmoteChangeEvent[];
        };
        setWsStatus({
          sevenTvWs: Boolean(payload.sevenTvWs),
          bttvWs: Boolean(payload.bttvWs),
        });
        if (Array.isArray(payload.recentEvents) && payload.recentEvents.length > 0) {
          setData((prev) => {
            if (!prev) return prev;
            const existingIds = new Set(prev.recentEvents.map((e) => e.eventId));
            const merged = [
              ...payload.recentEvents!.filter((e) => !existingIds.has(e.eventId)),
              ...prev.recentEvents,
            ].slice(0, 60);
            return { ...prev, recentEvents: merged };
          });
        }
      } catch {
        // ignore malformed payload
      }
    });

    es.addEventListener('status', (raw) => {
      try {
        const payload = JSON.parse((raw as MessageEvent).data) as {
          sevenTvWs: boolean;
          bttvWs: boolean;
        };
        setWsStatus({
          sevenTvWs: Boolean(payload.sevenTvWs),
          bttvWs: Boolean(payload.bttvWs),
        });
      } catch {
        // ignore
      }
    });

    es.addEventListener('emote_change', (raw) => {
      let ev: EmoteChangeEvent;
      try {
        ev = JSON.parse((raw as MessageEvent).data) as EmoteChangeEvent;
      } catch {
        return;
      }

      setData((prev) => {
        if (!prev) return prev;
        // Idempotent event log append
        const alreadyLogged = prev.recentEvents.some((item) => item.eventId === ev.eventId);
        const recentEvents = alreadyLogged
          ? prev.recentEvents
          : [ev, ...prev.recentEvents].slice(0, 60);

        // Apply real emote map mutation (keep test events out of permanent catalog unless added)
        let emotes = prev.emotes;
        if (!ev.simulated) {
          if (ev.type === 'added') {
            const exists = prev.emotes.some(
              (e) => e.provider === ev.provider && e.id === ev.emote.id && e.scope === ev.scope,
            );
            emotes = exists ? prev.emotes : [ev.emote, ...prev.emotes];
          } else if (ev.type === 'updated') {
            emotes = prev.emotes.map((e) =>
              e.provider === ev.provider && e.id === ev.emote.id ? ev.emote : e,
            );
          } else if (ev.type === 'removed') {
            emotes = prev.emotes.filter(
              (e) => !(e.provider === ev.provider && e.id === ev.emote.id && e.scope === ev.scope),
            );
          }
        }

        return {
          ...prev,
          emotes,
          recentEvents,
        };
      });

      onEventRef.current?.(ev);
    });

    es.onerror = () => {
      setSseConnected(false);
    };

    return () => {
      setSseConnected(false);
      es.close();
    };
  }, [cleanChannel, fetchChannel]);

  const buildEmoteLookup = useCallback(
    (config: Pick<OverlayConfig, 'enable7tv' | 'enableBttv' | 'enableFfz'>) => {
      const map = new Map<string, EmoteRecord>();
      if (!data) return map;

      // Priority: channel > global, 7TV > BTTV > FFZ (insert lowest priority first)
      const rank = (e: EmoteRecord) => {
        const scopeScore = e.scope === 'channel' ? 10 : 0;
        const provScore = e.provider === '7tv' ? 3 : e.provider === 'bttv' ? 2 : 1;
        return scopeScore + provScore;
      };

      const filtered = data.emotes
        .filter((e) => {
          if (e.provider === '7tv' && !config.enable7tv) return false;
          if (e.provider === 'bttv' && !config.enableBttv) return false;
          if (e.provider === 'ffz' && !config.enableFfz) return false;
          return true;
        })
        .sort((a, b) => rank(a) - rank(b));

      for (const emote of filtered) {
        map.set(emote.name, emote);
      }
      return map;
    },
    [data],
  );

  const channelEmoteCount = useMemo(
    () => data?.emotes.filter((e) => e.scope === 'channel').length ?? 0,
    [data],
  );

  return {
    data,
    loading,
    error,
    sseConnected,
    wsStatus,
    channelEmoteCount,
    refresh: () => fetchChannel(true),
    buildEmoteLookup,
  };
}
