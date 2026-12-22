import {
  DEFAULT_OVERLAY_CONFIG,
  type AnimationStyle,
  type BackdropStyle,
  type OverlayConfig,
  type OverlayFont,
} from '../shared/types';

export function serializeConfigToParams(config: OverlayConfig): string {
  const params = new URLSearchParams();
  params.set('channel', config.channel);
  params.set('fs', String(config.fontSize));
  params.set('lh', String(config.lineHeight));
  params.set('font', config.fontFamily);
  params.set('es', String(config.emoteScale));
  params.set('max', String(config.maxMessages));
  params.set('fade', String(config.fadeSeconds));
  params.set('bg', config.backdrop);
  params.set('bgo', String(config.backdropOpacity));
  params.set('tc', config.textColor.replace('#', ''));
  params.set('ts', config.showTimestamps ? '1' : '0');
  params.set('badges', config.showBadges ? '1' : '0');
  params.set('ph', config.showProviderHints ? '1' : '0');
  params.set('ev', config.showEmoteEvents ? '1' : '0');
  params.set('p7', config.enable7tv ? '1' : '0');
  params.set('pb', config.enableBttv ? '1' : '0');
  params.set('pf', config.enableFfz ? '1' : '0');
  params.set('pt', config.enableTwitchEmotes ? '1' : '0');
  params.set('hc', config.hideCommands ? '1' : '0');
  params.set('hb', config.hideBots ? '1' : '0');
  params.set('anim', config.animation);
  params.set('ab', config.alignBottom ? '1' : '0');
  if (config.botList.join(',') !== DEFAULT_OVERLAY_CONFIG.botList.join(',')) {
    params.set('bots', config.botList.join(','));
  }
  return params.toString();
}

export function parseConfigFromParams(search: string): OverlayConfig {
  const params = new URLSearchParams(search);
  const d = DEFAULT_OVERLAY_CONFIG;

  const num = (key: string, min: number, max: number, fb: number) => {
    const raw = params.get(key);
    if (raw === null) return fb;
    const v = Number(raw);
    if (!Number.isFinite(v)) return fb;
    return Math.min(max, Math.max(min, v));
  };
  const bool = (key: string, fb: boolean) => {
    const raw = params.get(key);
    if (raw === null) return fb;
    return raw === '1' || raw === 'true';
  };

  const fontRaw = params.get('font');
  const fontFamily: OverlayFont =
    fontRaw && ['manrope', 'jetbrains', 'system', 'rubik'].includes(fontRaw)
      ? (fontRaw as OverlayFont)
      : d.fontFamily;

  const bgRaw = params.get('bg');
  const backdrop: BackdropStyle =
    bgRaw && ['none', 'card', 'shadow'].includes(bgRaw) ? (bgRaw as BackdropStyle) : d.backdrop;

  const animRaw = params.get('anim');
  const animation: AnimationStyle =
    animRaw && ['slide-up', 'slide-left', 'fade', 'none'].includes(animRaw)
      ? (animRaw as AnimationStyle)
      : d.animation;

  const tcRaw = params.get('tc') ?? '';
  const textColor = /^[0-9a-fA-F]{6}$/.test(tcRaw) ? `#${tcRaw}` : d.textColor;

  const botsRaw = params.get('bots');
  const botList =
    botsRaw !== null
      ? botsRaw
          .split(',')
          .map((s) => s.trim().toLowerCase())
          .filter((s) => /^[a-z0-9_]{2,32}$/.test(s))
      : d.botList;

  const chRaw = (params.get('channel') ?? d.channel).trim().toLowerCase().replace(/^#/, '');
  const channel = /^[a-z0-9_]{2,32}$/.test(chRaw) ? chRaw : d.channel;

  return {
    channel,
    fontSize: num('fs', 12, 42, d.fontSize),
    lineHeight: num('lh', 1.1, 2.2, d.lineHeight),
    fontFamily,
    emoteScale: num('es', 1, 3, d.emoteScale),
    maxMessages: Math.round(num('max', 5, 100, d.maxMessages)),
    fadeSeconds: Math.round(num('fade', 0, 120, d.fadeSeconds)),
    backdrop,
    backdropOpacity: Math.round(num('bgo', 0, 95, d.backdropOpacity)),
    textColor,
    showTimestamps: bool('ts', d.showTimestamps),
    showBadges: bool('badges', d.showBadges),
    showProviderHints: bool('ph', d.showProviderHints),
    showEmoteEvents: bool('ev', d.showEmoteEvents),
    enable7tv: bool('p7', d.enable7tv),
    enableBttv: bool('pb', d.enableBttv),
    enableFfz: bool('pf', d.enableFfz),
    enableTwitchEmotes: bool('pt', d.enableTwitchEmotes),
    hideCommands: bool('hc', d.hideCommands),
    hideBots: bool('hb', d.hideBots),
    botList,
    animation,
    alignBottom: bool('ab', d.alignBottom),
    customCss: '',
  };
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} Б`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} КБ`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} ГБ`;
}

export function formatRelativeTime(timestamp: number | null): string {
  if (!timestamp) return '—';
  const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (diffSec < 10) return 'только что';
  if (diffSec < 60) return `${diffSec} сек. назад`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} мин. назад`;
  const diffH = Math.floor(diffMin / 60);
  if (diffH < 24) return `${diffH} ч. назад`;
  return new Date(timestamp).toLocaleDateString('ru-RU');
}

export function formatClock(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString('ru-RU', {
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatUptime(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (h > 0) return `${h}ч ${m}м`;
  if (m > 0) return `${m}м ${s}с`;
  return `${s}с`;
}
