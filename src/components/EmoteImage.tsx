import { useState } from 'react';
import type { EmoteProvider } from '../shared/types';

interface EmoteImageProps {
  src: string;
  alt: string;
  provider?: EmoteProvider;
  heightPx?: number;
  className?: string;
  title?: string;
}

export function EmoteImage({
  src,
  alt,
  provider,
  heightPx = 28,
  className = '',
  title,
}: EmoteImageProps) {
  const [failed, setFailed] = useState(false);

  if (failed || !src.startsWith('/emotes/')) {
    return (
      <span
        className="inline-flex items-center px-1 text-[0.82em] font-mono text-zinc-300 bg-white/10 rounded align-middle"
        title={title ?? `${alt} (${provider ?? 'emote'}) — fallback`}
      >
        {alt}
      </span>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      title={title ?? (provider ? `${alt} · ${provider.toUpperCase()}` : alt)}
      referrerPolicy="no-referrer"
      loading="eager"
      decoding="async"
      onError={() => setFailed(true)}
      style={{ height: `${heightPx}px`, width: 'auto' }}
      className={`inline-block align-middle object-contain select-none ${className}`}
    />
  );
}
