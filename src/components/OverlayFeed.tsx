import { useEffect, useState } from 'react';
import type { BadgeRecord, ChatMessage, EmoteRecord, OverlayConfig } from '../shared/types';
import { ChatMessageRenderer } from './ChatMessageRenderer';

interface OverlayFeedProps {
  messages: ChatMessage[];
  config: OverlayConfig;
  emoteMap: Map<string, EmoteRecord>;
  badgeMap: Map<string, BadgeRecord>;
  emptyHint?: string;
}

const FONT_CSS: Record<OverlayConfig['fontFamily'], string> = {
  manrope: '"Manrope", system-ui, sans-serif',
  jetbrains: '"JetBrains Mono", ui-monospace, monospace',
  system: 'system-ui, -apple-system, "Segoe UI", sans-serif',
  rubik: '"Manrope", "Segoe UI", system-ui, sans-serif',
};

export function OverlayFeed({ messages, config, emoteMap, badgeMap, emptyHint }: OverlayFeedProps) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (config.fadeSeconds <= 0) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [config.fadeSeconds]);

  // Apply custom CSS safely via style.textContent (only when provided)
  useEffect(() => {
    const id = 'emoterelay-custom-css';
    const existing = document.getElementById(id) as HTMLStyleElement | null;
    if (!config.customCss.trim()) {
      existing?.remove();
      return;
    }
    const styleEl = existing ?? document.createElement('style');
    styleEl.id = id;
    styleEl.textContent = config.customCss;
    if (!existing) document.head.appendChild(styleEl);
    return () => {
      styleEl.remove();
    };
  }, [config.customCss]);

  const visible = messages.slice(-config.maxMessages);

  return (
    <div
      id="emote-overlay-root"
      style={{ fontFamily: FONT_CSS[config.fontFamily] }}
      className={`w-full h-full flex flex-col gap-1.5 overflow-hidden px-3 py-3 ${
        config.alignBottom ? 'justify-end' : 'justify-start'
      }`}
    >
      {visible.length === 0 && emptyHint ? (
        <div className="text-sm text-zinc-400 text-center py-8">{emptyHint}</div>
      ) : (
        visible.map((msg) => {
          const expired =
            config.fadeSeconds > 0 && now - msg.timestamp > config.fadeSeconds * 1000;
          return (
            <ChatMessageRenderer
              key={msg.id}
              message={msg}
              config={config}
              emoteMap={emoteMap}
              badgeMap={badgeMap}
              expired={expired}
            />
          );
        })
      )}
    </div>
  );
}
