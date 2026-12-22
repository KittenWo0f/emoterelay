export type EmoteProvider = '7tv' | 'bttv' | 'ffz' | 'twitch';

export type EmoteScope = 'channel' | 'global';

export type EmoteChangeType = 'added' | 'removed' | 'updated';

export type AnimationStyle = 'slide-up' | 'slide-left' | 'fade' | 'none';

export type BackdropStyle = 'none' | 'card' | 'shadow';

export type OverlayFont = 'manrope' | 'jetbrains' | 'system' | 'rubik';

export interface EmoteRecord {
  id: string;
  name: string;
  provider: EmoteProvider;
  scope: EmoteScope;
  animated: boolean;
  zeroWidth: boolean;
  proxyPath: string; // e.g. /emotes/7tv/<id>/2x
  upstreamHint?: string;
  width?: number;
  height?: number;
  updatedAt: number;
}

export interface EmoteChangeEvent {
  eventId: string;
  channel: string;
  provider: EmoteProvider;
  type: EmoteChangeType;
  scope: EmoteScope;
  emote: EmoteRecord;
  oldName?: string;
  actor?: string;
  simulated?: boolean;
  timestamp: number;
}

export interface ProviderSyncState {
  status: 'ok' | 'stale' | 'error' | 'idle';
  count: number;
  lastSyncedAt: number | null;
  error?: string;
  wsConnected?: boolean;
  emoteSetId?: string | null;
}

export interface ChannelEmotesResponse {
  channel: string;
  twitchId: string | null;
  displayName: string;
  fetchedAt: number;
  stale: boolean;
  emotes: EmoteRecord[];
  recentEvents: EmoteChangeEvent[];
  providers: {
    '7tv': ProviderSyncState;
    bttv: ProviderSyncState;
    ffz: ProviderSyncState;
  };
  warnings: string[];
}

export interface CacheStats {
  totalFiles: number;
  totalBytes: number;
  maxBytes: number;
  hits: number;
  misses: number;
  upstreamErrors: number;
  negativeCached: number;
  inFlight: number;
  prewarmQueued: number;
  prewarmActive: number;
  watchedChannels: {
    channel: string;
    twitchId: string | null;
    emoteCount: number;
    subscribers: number;
    sevenTvWs: boolean;
    bttvWs: boolean;
    lastEventAt: number | null;
  }[];
  uptimeSeconds: number;
}

export interface OverlayConfig {
  channel: string;
  fontSize: number;
  lineHeight: number;
  fontFamily: OverlayFont;
  emoteScale: number;
  maxMessages: number;
  fadeSeconds: number; // 0 = never fade
  backdrop: BackdropStyle;
  backdropOpacity: number;
  textColor: string;
  showTimestamps: boolean;
  showBadges: boolean;
  showProviderHints: boolean;
  showEmoteEvents: boolean; // Chatterino-style live emote add/remove/rename notices
  enable7tv: boolean;
  enableBttv: boolean;
  enableFfz: boolean;
  enableTwitchEmotes: boolean;
  hideCommands: boolean;
  hideBots: boolean;
  botList: string[];
  animation: AnimationStyle;
  alignBottom: boolean;
  customCss: string;
}

export const DEFAULT_OVERLAY_CONFIG: OverlayConfig = {
  channel: 'andubrandu',
  fontSize: 18,
  lineHeight: 1.45,
  fontFamily: 'manrope',
  emoteScale: 1.6,
  maxMessages: 40,
  fadeSeconds: 0,
  backdrop: 'card',
  backdropOpacity: 55,
  textColor: '#F3F4F6',
  showTimestamps: false,
  showBadges: true,
  showProviderHints: false,
  showEmoteEvents: true,
  enable7tv: true,
  enableBttv: true,
  enableFfz: true,
  enableTwitchEmotes: true,
  hideCommands: true,
  hideBots: true,
  botList: ['nightbot', 'streamelements', 'moobot', 'streamlabs', 'fossabot', 'wizebot'],
  animation: 'slide-up',
  alignBottom: true,
  customCss: '',
};

export interface BadgeRecord {
  key: string; // e.g. "subscriber/12" or "moderator/1"
  setId: string;
  version: string;
  title: string;
  scope: 'global' | 'channel';
  uuid: string;
  proxyPath: string; // e.g. "/badges/<uuid>/2"
}

export interface ChannelBadgesResponse {
  channel: string;
  fetchedAt: number;
  global: BadgeRecord[];
  channelBadges: BadgeRecord[];
}

export interface ChatBadge {
  setId: string;
  version: string;
  label: string;
  type:
    | 'broadcaster'
    | 'mod'
    | 'vip'
    | 'sub'
    | 'founder'
    | 'partner'
    | 'prime'
    | 'turbo'
    | 'bits'
    | 'gifter'
    | 'other';
}

export interface ChatMessage {
  id: string;
  user: string;
  displayName: string;
  color: string;
  text: string;
  timestamp: number;
  badges: ChatBadge[];
  twitchEmotes?: Record<string, string[]>;
  kind: 'chat' | 'emote_event' | 'system';
  eventMeta?: EmoteChangeEvent;
}
