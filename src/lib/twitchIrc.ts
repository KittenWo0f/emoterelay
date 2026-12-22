import type { ChatBadge, ChatMessage } from '../shared/types';

export type IrcConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'error';

const FALLBACK_COLORS = [
  '#F87171',
  '#FB923C',
  '#FACC15',
  '#4ADE80',
  '#38BDF8',
  '#818CF8',
  '#C084FC',
  '#F472B6',
];

function pickDeterministicColor(user: string): string {
  let hash = 0;
  for (let i = 0; i < user.length; i++) {
    hash = (hash * 31 + user.charCodeAt(i)) | 0;
  }
  return FALLBACK_COLORS[Math.abs(hash) % FALLBACK_COLORS.length];
}

function unescapeTagValue(val: string): string {
  return val
    .replace(/\\s/g, ' ')
    .replace(/\\:/g, ';')
    .replace(/\\\\/g, '\\')
    .replace(/\\r/g, '\r')
    .replace(/\\n/g, '\n');
}

function parseTags(rawTags: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const pair of rawTags.split(';')) {
    const eq = pair.indexOf('=');
    if (eq === -1) continue;
    const key = pair.slice(0, eq);
    const val = pair.slice(eq + 1);
    out[key] = unescapeTagValue(val);
  }
  return out;
}

const BADGE_LABELS: Record<string, { type: ChatBadge['type']; label: string }> = {
  broadcaster: { type: 'broadcaster', label: 'Стример' },
  moderator: { type: 'mod', label: 'Модератор' },
  vip: { type: 'vip', label: 'VIP' },
  subscriber: { type: 'sub', label: 'Подписчик' },
  founder: { type: 'founder', label: 'Основатель' },
  partner: { type: 'partner', label: 'Партнёр Twitch' },
  premium: { type: 'prime', label: 'Prime Gaming' },
  turbo: { type: 'turbo', label: 'Twitch Turbo' },
  bits: { type: 'bits', label: 'Bits' },
  'sub-gifter': { type: 'gifter', label: 'Даритель подписок' },
};

function parseBadges(rawBadges: string | undefined): ChatBadge[] {
  if (!rawBadges) return [];
  const badges: ChatBadge[] = [];
  for (const item of rawBadges.split(',')) {
    const slash = item.indexOf('/');
    if (slash === -1) continue;
    const setId = item.slice(0, slash).trim();
    const version = item.slice(slash + 1).trim();
    if (!setId || !version) continue;
    const known = BADGE_LABELS[setId];
    badges.push({
      setId,
      version,
      type: known?.type ?? 'other',
      label: known?.label ?? setId,
    });
  }
  return badges;
}

function parseTwitchEmotes(raw: string | undefined): Record<string, string[]> | undefined {
  if (!raw) return undefined;
  const map: Record<string, string[]> = {};
  for (const entry of raw.split('/')) {
    const colon = entry.indexOf(':');
    if (colon === -1) continue;
    const id = entry.slice(0, colon);
    const ranges = entry.slice(colon + 1).split(',').filter(Boolean);
    if (id && ranges.length > 0) {
      map[id] = ranges;
    }
  }
  return Object.keys(map).length > 0 ? map : undefined;
}

export function parseIrcMessageLine(line: string): ChatMessage | null {
  if (!line.includes('PRIVMSG')) return null;

  let tags: Record<string, string> = {};
  let rest = line;

  if (rest.startsWith('@')) {
    const sp = rest.indexOf(' ');
    if (sp === -1) return null;
    tags = parseTags(rest.slice(1, sp));
    rest = rest.slice(sp + 1);
  }

  let user = 'viewer';
  if (rest.startsWith(':')) {
    const sp = rest.indexOf(' ');
    if (sp === -1) return null;
    const prefix = rest.slice(1, sp);
    const bang = prefix.indexOf('!');
    user = (bang !== -1 ? prefix.slice(0, bang) : prefix).toLowerCase();
    rest = rest.slice(sp + 1);
  }

  const msgMarker = rest.indexOf(' :');
  if (msgMarker === -1) return null;
  let text = rest.slice(msgMarker + 2);
  if (text.startsWith('\u0001ACTION ') && text.endsWith('\u0001')) {
    text = text.slice(8, -1);
  }

  const displayName = tags['display-name'] || user;
  const color = tags.color && /^#[0-9a-fA-F]{6}$/.test(tags.color)
    ? tags.color
    : pickDeterministicColor(user);

  const id = tags.id || `irc-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  return {
    id,
    user,
    displayName,
    color,
    text,
    timestamp: tags['tmi-sent-ts'] ? Number(tags['tmi-sent-ts']) : Date.now(),
    badges: parseBadges(tags.badges),
    twitchEmotes: parseTwitchEmotes(tags.emotes),
    kind: 'chat',
  };
}

interface TwitchIrcOptions {
  channel: string;
  onMessage: (msg: ChatMessage) => void;
  onStatus: (status: IrcConnectionStatus) => void;
}

export class TwitchIrcClient {
  private channel: string;
  private onMessage: (msg: ChatMessage) => void;
  private onStatus: (status: IrcConnectionStatus) => void;
  private ws: WebSocket | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private attempt = 0;
  private disposed = false;

  constructor(options: TwitchIrcOptions) {
    this.channel = options.channel.trim().toLowerCase().replace(/^#/, '');
    this.onMessage = options.onMessage;
    this.onStatus = options.onStatus;
  }

  connect(): void {
    if (this.disposed) return;
    this.cleanupSocket();
    this.onStatus('connecting');

    let ws: WebSocket;
    try {
      ws = new WebSocket('wss://irc-ws.chat.twitch.tv:443');
    } catch {
      this.onStatus('error');
      this.scheduleReconnect();
      return;
    }

    this.ws = ws;

    ws.onopen = () => {
      this.attempt = 0;
      ws.send('CAP REQ :twitch.tv/tags twitch.tv/commands');
      const anonNick = `justinfan${Math.floor(10000 + Math.random() * 89999)}`;
      ws.send('PASS SCHMOOPIIE');
      ws.send(`NICK ${anonNick}`);
      ws.send(`JOIN #${this.channel}`);
      this.onStatus('connected');
    };

    ws.onmessage = (event) => {
      const data = String(event.data || '');
      const lines = data.split(/\r?\n/).filter(Boolean);
      for (const line of lines) {
        if (line.startsWith('PING ')) {
          ws.send(line.replace('PING', 'PONG'));
          continue;
        }
        if (line.includes(' RECONNECT')) {
          ws.close();
          continue;
        }
        const parsed = parseIrcMessageLine(line);
        if (parsed) {
          this.onMessage(parsed);
        }
      }
    };

    ws.onclose = () => {
      if (this.disposed) return;
      this.onStatus('disconnected');
      this.scheduleReconnect();
    };

    ws.onerror = () => {
      if (this.disposed) return;
      this.onStatus('error');
    };
  }

  private scheduleReconnect(): void {
    if (this.disposed || this.reconnectTimer) return;
    const delay = Math.min(30000, 1500 * Math.pow(1.8, this.attempt));
    this.attempt++;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  private cleanupSocket(): void {
    if (this.ws) {
      this.ws.onopen = null;
      this.ws.onmessage = null;
      this.ws.onclose = null;
      this.ws.onerror = null;
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
  }

  disconnect(): void {
    this.disposed = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.cleanupSocket();
    this.onStatus('disconnected');
  }
}
