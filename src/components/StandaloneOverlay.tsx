import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ChatMessage,
  EmoteChangeEvent,
  OverlayConfig,
} from '../shared/types';
import { parseConfigFromParams } from '../lib/overlayUrl';
import { TwitchIrcClient } from '../lib/twitchIrc';
import { useChannelBadges } from '../hooks/useChannelBadges';
import { useChannelEmotes } from '../hooks/useChannelEmotes';
import { OverlayFeed } from './OverlayFeed';

export function StandaloneOverlay() {
  const [config] = useState<OverlayConfig>(() =>
    parseConfigFromParams(window.location.search),
  );
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const configRef = useRef(config);
  configRef.current = config;

  // Enforce strictly transparent OBS background
  useEffect(() => {
    document.documentElement.classList.add('overlay-mode');
    document.body.classList.add('overlay-mode');
    return () => {
      document.documentElement.classList.remove('overlay-mode');
      document.body.classList.remove('overlay-mode');
    };
  }, []);

  const handleEmoteEvent = useCallback((ev: EmoteChangeEvent) => {
    if (!configRef.current.showEmoteEvents) return;
    setMessages((prev) => {
      const id = `ev-${ev.eventId}`;
      if (prev.some((m) => m.id === id)) return prev;
      const msg: ChatMessage = {
        id,
        user: 'system',
        displayName: ev.provider.toUpperCase(),
        color: '#A78BFA',
        text: '',
        timestamp: ev.timestamp,
        badges: [],
        kind: 'emote_event',
        eventMeta: ev,
      };
      return [...prev.slice(-(configRef.current.maxMessages - 1)), msg];
    });
  }, []);

  const { buildEmoteLookup } = useChannelEmotes({
    channel: config.channel,
    onEmoteEvent: handleEmoteEvent,
  });
  const { badgeMap } = useChannelBadges(config.channel);

  const emoteMap = useMemo(
    () => buildEmoteLookup(config),
    [buildEmoteLookup, config.enable7tv, config.enableBttv, config.enableFfz],
  );

  // Direct client-to-Twitch anonymous IRC WebSocket (zero load on VPS tunnel)
  useEffect(() => {
    const channel = config.channel.trim().toLowerCase();
    if (!/^[a-z0-9_]{2,32}$/.test(channel)) return;

    const client = new TwitchIrcClient({
      channel,
      onStatus: () => undefined,
      onMessage: (msg) => {
        const cfg = configRef.current;
        if (cfg.hideCommands && msg.text.startsWith('!')) return;
        if (cfg.hideBots && cfg.botList.includes(msg.user)) return;
        setMessages((prev) => {
          if (prev.some((m) => m.id === msg.id)) return prev;
          return [...prev.slice(-(cfg.maxMessages - 1)), msg];
        });
      },
    });

    client.connect();
    return () => client.disconnect();
  }, [config.channel]);

  return (
    <div className="w-screen h-screen overflow-hidden bg-transparent">
      <OverlayFeed messages={messages} config={config} emoteMap={emoteMap} badgeMap={badgeMap} />
    </div>
  );
}
