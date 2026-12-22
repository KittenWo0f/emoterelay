import { useMemo, useState } from 'react';
import {
  BadgeCheck,
  Crown,
  Gem,
  Gift,
  Shield,
  Sparkles,
  Star,
  Video,
  Zap,
} from 'lucide-react';
import type {
  BadgeRecord,
  ChatBadge,
  ChatMessage,
  EmoteRecord,
  OverlayConfig,
} from '../shared/types';
import { formatClock } from '../lib/overlayUrl';
import { EmoteImage } from './EmoteImage';

interface ChatMessageRendererProps {
  message: ChatMessage;
  config: OverlayConfig;
  emoteMap: Map<string, EmoteRecord>;
  badgeMap: Map<string, BadgeRecord>;
  expired?: boolean;
}

function getTwitchRangeMap(twitchEmotes?: Record<string, string[]>): Map<number, { end: number; id: string }> {
  const map = new Map<number, { end: number; id: string }>();
  if (!twitchEmotes) return map;
  for (const [id, ranges] of Object.entries(twitchEmotes)) {
    for (const r of ranges) {
      const [s, e] = r.split('-').map(Number);
      if (Number.isFinite(s) && Number.isFinite(e) && e >= s) {
        map.set(s, { end: e, id });
      }
    }
  }
  return map;
}

interface Token {
  type: 'text' | 'emote' | 'twitch_emote';
  value: string;
  emote?: EmoteRecord;
  twitchId?: string;
  overlays?: EmoteRecord[];
}

function tokenizeMessage(
  text: string,
  emoteMap: Map<string, EmoteRecord>,
  twitchEmotes: Record<string, string[]> | undefined,
  enableTwitch: boolean,
): Token[] {
  const rawSegments: Array<{ type: 'text' | 'twitch_emote'; text: string; id?: string }> = [];

  if (enableTwitch && twitchEmotes) {
    const chars = Array.from(text);
    const rangeMap = getTwitchRangeMap(twitchEmotes);
    let cursor = 0;
    let buf = '';
    while (cursor < chars.length) {
      const hit = rangeMap.get(cursor);
      if (hit) {
        if (buf) {
          rawSegments.push({ type: 'text', text: buf });
          buf = '';
        }
        const emoteText = chars.slice(cursor, hit.end + 1).join('');
        rawSegments.push({ type: 'twitch_emote', text: emoteText, id: hit.id });
        cursor = hit.end + 1;
      } else {
        buf += chars[cursor];
        cursor++;
      }
    }
    if (buf) rawSegments.push({ type: 'text', text: buf });
  } else {
    rawSegments.push({ type: 'text', text });
  }

  const tokens: Token[] = [];
  for (const seg of rawSegments) {
    if (seg.type === 'twitch_emote' && seg.id) {
      tokens.push({ type: 'twitch_emote', value: seg.text, twitchId: seg.id });
      continue;
    }

    const parts = seg.text.split(/(\s+)/);
    for (const part of parts) {
      if (!part) continue;
      if (/^\s+$/.test(part)) {
        tokens.push({ type: 'text', value: part });
        continue;
      }

      const found = emoteMap.get(part);
      if (!found) {
        tokens.push({ type: 'text', value: part });
        continue;
      }

      // Zero-width stacking (7TV / BTTV overlays onto the preceding emote)
      if (found.zeroWidth) {
        let prevEmoteIdx = -1;
        for (let i = tokens.length - 1; i >= 0; i--) {
          if (tokens[i].type === 'emote' || tokens[i].type === 'twitch_emote') {
            prevEmoteIdx = i;
            break;
          }
          if (tokens[i].type === 'text' && tokens[i].value.trim().length > 0) {
            break;
          }
        }
        if (prevEmoteIdx >= 0) {
          const target = tokens[prevEmoteIdx];
          target.overlays = [...(target.overlays ?? []), found];
          // Remove trailing whitespace token right before the zero-width emote
          if (tokens.length - 1 > prevEmoteIdx && tokens[tokens.length - 1].type === 'text') {
            tokens.pop();
          }
          continue;
        }
      }

      tokens.push({ type: 'emote', value: part, emote: found });
    }
  }

  return tokens;
}

function BadgeFallback({ badge, sizePx }: { badge: ChatBadge; sizePx: number }) {
  const styles: Record<ChatBadge['type'], { bg: string; icon: React.ReactNode }> = {
    broadcaster: { bg: 'bg-[#E91916]', icon: <Video className="w-[68%] h-[68%]" strokeWidth={2.4} /> },
    mod: { bg: 'bg-[#00AD03]', icon: <Shield className="w-[68%] h-[68%]" strokeWidth={2.4} /> },
    vip: { bg: 'bg-[#E005B9]', icon: <Gem className="w-[68%] h-[68%]" strokeWidth={2.3} /> },
    sub: { bg: 'bg-[#7C3AED]', icon: <Star className="w-[66%] h-[66%] fill-current" strokeWidth={2} /> },
    founder: { bg: 'bg-[#9333EA]', icon: <Sparkles className="w-[68%] h-[68%]" strokeWidth={2.3} /> },
    partner: { bg: 'bg-[#9146FF]', icon: <BadgeCheck className="w-[72%] h-[72%]" strokeWidth={2.4} /> },
    prime: { bg: 'bg-[#00A8E1]', icon: <Crown className="w-[68%] h-[68%]" strokeWidth={2.3} /> },
    turbo: { bg: 'bg-[#6441A5]', icon: <Zap className="w-[66%] h-[66%] fill-current" strokeWidth={2} /> },
    bits: { bg: 'bg-[#4F46E5]', icon: <Gem className="w-[66%] h-[66%] fill-current" strokeWidth={2} /> },
    gifter: { bg: 'bg-[#0284C7]', icon: <Gift className="w-[68%] h-[68%]" strokeWidth={2.3} /> },
    other: { bg: 'bg-zinc-600', icon: <span className="text-[0.58em] font-bold uppercase">{badge.setId.slice(0, 1)}</span> },
  };
  const entry = styles[badge.type];

  return (
    <span
      title={badge.label}
      style={{ width: `${sizePx}px`, height: `${sizePx}px` }}
      className={`inline-flex items-center justify-center rounded-[3px] text-white shrink-0 align-middle ${entry.bg}`}
    >
      {entry.icon}
    </span>
  );
}

function BadgeIcon({
  badge,
  badgeMap,
  sizePx,
}: {
  badge: ChatBadge;
  badgeMap: Map<string, BadgeRecord>;
  sizePx: number;
}) {
  const [failed, setFailed] = useState(false);
  const record = badgeMap.get(`${badge.setId}/${badge.version}`);

  if (!record || failed || !record.proxyPath.startsWith('/badges/')) {
    return <BadgeFallback badge={badge} sizePx={sizePx} />;
  }

  return (
    <img
      src={record.proxyPath}
      alt={record.title || badge.label}
      title={record.title || badge.label}
      referrerPolicy="no-referrer"
      decoding="async"
      onError={() => setFailed(true)}
      style={{ width: `${sizePx}px`, height: `${sizePx}px` }}
      className="inline-block rounded-[2px] object-contain shrink-0 align-middle select-none"
    />
  );
}

export function ChatMessageRenderer({
  message,
  config,
  emoteMap,
  badgeMap,
  expired = false,
}: ChatMessageRendererProps) {
  const animClass =
    config.animation === 'slide-up'
      ? 'animate-msg-slide-up'
      : config.animation === 'slide-left'
        ? 'animate-msg-slide-left'
        : config.animation === 'fade'
          ? 'animate-msg-fade'
          : '';

  const emoteHeight = Math.round(config.fontSize * config.emoteScale);

  const tokens = useMemo(() => {
    if (message.kind !== 'chat') return [];
    return tokenizeMessage(
      message.text,
      emoteMap,
      message.twitchEmotes,
      config.enableTwitchEmotes,
    );
  }, [message.kind, message.text, message.twitchEmotes, emoteMap, config.enableTwitchEmotes]);

  const cardBgStyle =
    config.backdrop === 'card'
      ? { backgroundColor: `rgba(12, 15, 20, ${config.backdropOpacity / 100})` }
      : undefined;

  const textShadowStyle =
    config.backdrop === 'shadow'
      ? { textShadow: '0 1px 3px rgba(0,0,0,0.95), 0 0 8px rgba(0,0,0,0.85)' }
      : undefined;

  // Chatterino-style live emote update line
  if (message.kind === 'emote_event' && message.eventMeta) {
    const ev = message.eventMeta;
    const actionText =
      ev.type === 'added'
        ? 'добавлен смайл'
        : ev.type === 'removed'
          ? 'удалён смайл'
          : 'переименован смайл';
    const accentColor =
      ev.type === 'added'
        ? 'text-emerald-400'
        : ev.type === 'removed'
          ? 'text-rose-400'
          : 'text-amber-400';

    return (
      <div
        className={`emote-msg-event transition-opacity duration-500 ${expired ? 'opacity-0' : 'opacity-100'} ${animClass}`}
      >
        <div
          style={{
            ...cardBgStyle,
            ...textShadowStyle,
            fontSize: `${Math.max(12, Math.round(config.fontSize * 0.82))}px`,
            lineHeight: config.lineHeight,
          }}
          className={`flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md ${
            config.backdrop === 'card' ? 'px-2.5 py-1.5 border border-white/10' : 'py-0.5'
          } text-zinc-300`}
        >
          {config.showTimestamps && (
            <span className="font-mono text-[0.82em] text-zinc-400 tabular-nums">
              {formatClock(ev.timestamp)}
            </span>
          )}
          <span className="font-mono text-[0.82em] uppercase tracking-wide text-zinc-400">
            {ev.provider}
          </span>
          <span aria-hidden="true" className="text-zinc-500">·</span>
          <span className={`font-medium ${accentColor}`}>{actionText}</span>
          {ev.type === 'updated' && ev.oldName ? (
            <span className="font-mono text-zinc-200">
              {ev.oldName} <span className="text-zinc-500">→</span> {ev.emote.name}
            </span>
          ) : (
            <span className="font-mono text-zinc-100">{ev.emote.name}</span>
          )}
          <EmoteImage
            src={ev.emote.proxyPath}
            alt={ev.emote.name}
            provider={ev.provider}
            heightPx={Math.round(config.fontSize * 1.35)}
            className={ev.type === 'removed' ? 'opacity-50 grayscale' : ''}
          />
          {ev.simulated && (
            <span className="text-[0.8em] text-zinc-400">(тест)</span>
          )}
        </div>
      </div>
    );
  }

  return (
    <div
      className={`emote-msg-row transition-opacity duration-500 ${expired ? 'opacity-0' : 'opacity-100'} ${animClass}`}
    >
      <div
        style={{
          ...cardBgStyle,
          ...textShadowStyle,
          fontSize: `${config.fontSize}px`,
          lineHeight: config.lineHeight,
          color: config.textColor,
        }}
        className={`emote-msg-inner break-words rounded-md ${
          config.backdrop === 'card' ? 'px-2.5 py-1.5' : 'py-0.5'
        }`}
      >
        {config.showTimestamps && (
          <span className="mr-1.5 font-mono text-[0.74em] text-zinc-400 tabular-nums align-middle">
            {formatClock(message.timestamp)}
          </span>
        )}

        {config.showBadges && message.badges.length > 0 && (
          <span className="inline-flex items-center gap-1 mr-1.5 align-middle">
            {message.badges.map((b, i) => (
              <BadgeIcon
                key={`${b.setId}-${b.version}-${i}`}
                badge={b}
                badgeMap={badgeMap}
                sizePx={Math.max(14, Math.round(config.fontSize * 0.96))}
              />
            ))}
          </span>
        )}

        <span
          style={{ color: message.color }}
          className="font-semibold tracking-[0.005em] align-middle"
        >
          {message.displayName}
        </span>
        <span className="text-zinc-400 mr-1.5 align-middle">:</span>

        <span className="align-middle">
          {tokens.map((tok, i) => {
            if (tok.type === 'text') {
              return <span key={i}>{tok.value}</span>;
            }

            if (tok.type === 'twitch_emote' && tok.twitchId) {
              const src = `/emotes/twitch/${encodeURIComponent(tok.twitchId)}/2x`;
              return (
                <span key={i} className="relative inline-flex items-center justify-center align-middle mx-[1px]">
                  <EmoteImage src={src} alt={tok.value} provider="twitch" heightPx={emoteHeight} />
                  {tok.overlays?.map((ov, oi) => (
                    <EmoteImage
                      key={oi}
                      src={ov.proxyPath}
                      alt={ov.name}
                      provider={ov.provider}
                      heightPx={emoteHeight}
                      className="absolute inset-0 m-auto pointer-events-none"
                    />
                  ))}
                </span>
              );
            }

            if (tok.type === 'emote' && tok.emote) {
              return (
                <span
                  key={i}
                  className="relative inline-flex items-center justify-center align-middle mx-[1px]"
                >
                  <EmoteImage
                    src={tok.emote.proxyPath}
                    alt={tok.emote.name}
                    provider={tok.emote.provider}
                    heightPx={emoteHeight}
                  />
                  {tok.overlays?.map((ov, oi) => (
                    <EmoteImage
                      key={oi}
                      src={ov.proxyPath}
                      alt={ov.name}
                      provider={ov.provider}
                      heightPx={emoteHeight}
                      className="absolute inset-0 m-auto pointer-events-none"
                    />
                  ))}
                  {config.showProviderHints && (
                    <sup className="ml-0.5 text-[0.48em] font-mono text-zinc-400 uppercase">
                      {tok.emote.provider}
                    </sup>
                  )}
                </span>
              );
            }

            return null;
          })}
        </span>
      </div>
    </div>
  );
}
