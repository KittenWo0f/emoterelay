import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Edit3,
  Plus,
  Radio,
  Send,
  Trash2,
} from 'lucide-react';
import {
  type ChatMessage,
  type EmoteChangeEvent,
  type EmoteChangeType,
  type EmoteProvider,
  type OverlayConfig,
} from './shared/types';
import { parseConfigFromParams, serializeConfigToParams } from './lib/overlayUrl';
import { TwitchIrcClient, type IrcConnectionStatus } from './lib/twitchIrc';
import { useChannelBadges } from './hooks/useChannelBadges';
import { useChannelEmotes } from './hooks/useChannelEmotes';
import { ConfiguratorPanel } from './components/ConfiguratorPanel';
import { OverlayFeed } from './components/OverlayFeed';
import { EmotesAndEventsTab } from './components/EmotesAndEventsTab';
import { CacheStatusTab } from './components/CacheStatusTab';
import { DeployGuideTab } from './components/DeployGuideTab';
import { StandaloneOverlay } from './components/StandaloneOverlay';

type StudioTab = 'config' | 'emotes' | 'cache' | 'deploy';
type PreviewBg = 'checker' | 'dark' | 'light';

export default function App() {
  const pathname = window.location.pathname;

  // Standalone transparent route for OBS Browser Source (stateless URL)
  if (pathname === '/overlay') {
    return <StandaloneOverlay />;
  }

  return <StudioWorkspace />;
}

function StudioWorkspace() {
  const [tab, setTab] = useState<StudioTab>('config');
  const [previewBg, setPreviewBg] = useState<PreviewBg>('checker');
  const [config, setConfig] = useState<OverlayConfig>(() =>
    parseConfigFromParams(window.location.search),
  );
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [ircEnabled, setIrcEnabled] = useState(false);
  const [ircStatus, setIrcStatus] = useState<IrcConnectionStatus>('disconnected');
  const [draftMsg, setDraftMsg] = useState('');
  const [copiedLabel, setCopiedLabel] = useState<string | null>(null);

  const configRef = useRef(config);
  configRef.current = config;
  const seededChannelRef = useRef<string | null>(null);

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

  const {
    data: emoteData,
    loading: loadingEmotes,
    error: emoteError,
    sseConnected,
    wsStatus,
    channelEmoteCount,
    refresh: refreshEmotes,
    buildEmoteLookup,
  } = useChannelEmotes({
    channel: config.channel,
    onEmoteEvent: handleEmoteEvent,
  });
  const { badgeMap } = useChannelBadges(config.channel);

  const emoteMap = useMemo(
    () => buildEmoteLookup(config),
    [buildEmoteLookup, config.enable7tv, config.enableBttv, config.enableFfz],
  );

  // Seed initial sample preview messages using real cached emote names from the loaded channel
  useEffect(() => {
    if (!emoteData || emoteData.emotes.length === 0) return;
    if (seededChannelRef.current === emoteData.channel) return;
    seededChannelRef.current = emoteData.channel;

    const chan7tv = emoteData.emotes.filter((e) => e.provider === '7tv' && !e.zeroWidth);
    const chanBttv = emoteData.emotes.filter((e) => e.provider === 'bttv' && !e.zeroWidth);
    const anyEmote = emoteData.emotes.filter((e) => !e.zeroWidth);

    const e1 = chan7tv[0]?.name ?? anyEmote[0]?.name ?? 'CatJam';
    const e2 = chan7tv[1]?.name ?? anyEmote[1]?.name ?? 'PepeLaugh';
    const e3 = chanBttv[0]?.name ?? anyEmote[2]?.name ?? 'OMEGALUL';
    const e4 = chan7tv[2]?.name ?? anyEmote[3]?.name ?? e1;

    const now = Date.now();
    const samples: ChatMessage[] = [
      {
        id: `sample-1-${emoteData.channel}`,
        user: 'alex_stream',
        displayName: 'AlexStream',
        color: '#38BDF8',
        text: `Всем привет! Смайлики грузятся через локальный кеш ${e1} ${e2}`,
        timestamp: now - 18000,
        badges: [
          { setId: 'subscriber', version: '0', type: 'sub', label: 'Подписчик' },
          { setId: 'premium', version: '1', type: 'prime', label: 'Prime Gaming' },
        ],
        kind: 'chat',
      },
      {
        id: `sample-2-${emoteData.channel}`,
        user: 'mod_katya',
        displayName: 'ModKatya',
        color: '#4ADE80',
        text: `Если 7TV или BTTV поменяют сет, оверлей обновится сам как в Chatterino ${e3}`,
        timestamp: now - 11000,
        badges: [
          { setId: 'moderator', version: '1', type: 'mod', label: 'Модератор' },
          { setId: 'founder', version: '0', type: 'founder', label: 'Основатель' },
        ],
        kind: 'chat',
      },
      {
        id: `sample-3-${emoteData.channel}`,
        user: 'denis_gg',
        displayName: 'DenisGG',
        color: '#C084FC',
        text: `Никаких битых картинок в OBS ${e4} ${e1}`,
        timestamp: now - 4000,
        badges: [
          { setId: 'vip', version: '1', type: 'vip', label: 'VIP' },
          { setId: 'partner', version: '1', type: 'partner', label: 'Партнёр Twitch' },
        ],
        kind: 'chat',
      },
    ];

    setMessages((prev) => (prev.length === 0 ? samples : prev));
  }, [emoteData]);

  // Optional live Twitch IRC connection in preview
  useEffect(() => {
    if (!ircEnabled) {
      setIrcStatus('disconnected');
      return;
    }

    const client = new TwitchIrcClient({
      channel: config.channel,
      onStatus: setIrcStatus,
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
  }, [ircEnabled, config.channel]);

  const updateConfig = useCallback((patch: Partial<OverlayConfig>) => {
    setConfig((prev) => ({ ...prev, ...patch }));
  }, []);

  const handleChannelCommit = useCallback((channel: string) => {
    seededChannelRef.current = null;
    setMessages([]);
    updateConfig({ channel });
  }, [updateConfig]);

  const handleSendLocalPreviewMsg = (e: React.FormEvent) => {
    e.preventDefault();
    const raw = draftMsg.trim();
    const sampleEmote = emoteData?.emotes.find((em) => !em.zeroWidth)?.name ?? 'OMEGALUL';
    const text = raw || `Проверка смайла через прокси-кеш ${sampleEmote}`;
    const msg: ChatMessage = {
      id: `local-${Date.now()}`,
      user: 'preview_user',
      displayName: 'Вы',
      color: '#F472B6',
      text,
      timestamp: Date.now(),
      badges: [{ setId: 'broadcaster', version: '1', type: 'broadcaster', label: 'Стример' }],
      kind: 'chat',
    };
    setMessages((prev) => [...prev.slice(-(config.maxMessages - 1)), msg]);
    setDraftMsg('');
  };

  const handleTriggerTestEvent = useCallback(
    async (type: EmoteChangeType, provider: EmoteProvider) => {
      const res = await fetch(
        `/api/channels/${encodeURIComponent(config.channel)}/test-event`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ type, provider }),
        },
      );
      if (!res.ok) {
        return;
      }
      // Also make sure live event lines are visible in preview when testing
      if (!configRef.current.showEmoteEvents) {
        setConfig((prev) => ({ ...prev, showEmoteEvents: true }));
      }
    },
    [config.channel],
  );

  const origin = window.location.origin;
  const queryParams = serializeConfigToParams(config);
  const overlayUrl = `${origin}/overlay?${queryParams}`;
  const configShareUrl = `${origin}/?${queryParams}`;

  const copyUrl = (url: string, label: string) => {
    navigator.clipboard.writeText(url).catch(() => undefined);
    setCopiedLabel(label);
    setTimeout(() => setCopiedLabel((cur) => (cur === label ? null : cur)), 1800);
  };

  const previewBgClass =
    previewBg === 'checker'
      ? 'checker-bg'
      : previewBg === 'light'
        ? 'bg-zinc-200'
        : 'bg-[#090B0E]';

  const ircLabel =
    ircStatus === 'connected'
      ? 'Чат подключён'
      : ircStatus === 'connecting'
        ? 'Подключение…'
        : ircStatus === 'error'
          ? 'Ошибка WS'
          : 'Подключить живой чат';

  return (
    <div className="min-h-screen lg:h-screen lg:overflow-hidden flex flex-col bg-[#0C0F14] text-[#EDF0F5]">
      {/* Строгий трёхзонный Top Bar */}
      <header className="h-14 shrink-0 px-5 border-b border-white/[0.08] bg-[#0F1319] flex items-center justify-between gap-8">
        <button
          type="button"
          onClick={() => setTab('config')}
          className="text-base font-bold tracking-tight text-white whitespace-nowrap shrink-0 cursor-pointer"
        >
          EmoteRelay
        </button>

        <nav className="flex items-center gap-6 text-sm font-medium overflow-x-auto">
          {([
            ['config', 'Конфигуратор'],
            ['emotes', 'Смайлики'],
            ['cache', 'Кеш'],
            ['deploy', 'Cloudflare и VPS'],
          ] as Array<[StudioTab, string]>).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={`h-14 px-1 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                tab === id
                  ? 'border-violet-500 text-white'
                  : 'border-transparent text-zinc-400 hover:text-zinc-200'
              }`}
            >
              {label}
            </button>
          ))}
        </nav>

        <div className="flex items-center shrink-0">
          <button
            type="button"
            onClick={() => copyUrl(overlayUrl, 'top')}
            className="h-9 px-3.5 rounded-md bg-violet-600 hover:bg-violet-500 text-white text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {copiedLabel === 'top' ? (
              <Check className="w-3.5 h-3.5" />
            ) : (
              <Copy className="w-3.5 h-3.5" />
            )}
            {copiedLabel === 'top' ? 'Ссылка скопирована' : 'Копировать URL OBS'}
          </button>
        </div>
      </header>

      {/* Рабочая область */}
      {tab === 'config' && (
        <div className="flex-1 flex flex-col lg:flex-row min-h-0 overflow-hidden">
          <ConfiguratorPanel
            config={config}
            onChange={updateConfig}
            onChannelCommit={handleChannelCommit}
            loadingEmotes={loadingEmotes}
            overlayUrl={overlayUrl}
            configShareUrl={configShareUrl}
            onCopyUrl={copyUrl}
            copiedLabel={copiedLabel}
          />

          <main className="flex-1 flex flex-col min-w-0 min-h-[420px] lg:min-h-0 p-4 gap-3 overflow-hidden">
            {/* Панель управления предпросмотром */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-zinc-400">
                <span className="text-zinc-200 font-medium">#{config.channel}</span>
                <span aria-hidden="true" className="text-zinc-600">·</span>
                <span className="tabular-nums">
                  {channelEmoteCount} кан. / {emoteData?.emotes.length ?? 0} всего
                </span>
                <span aria-hidden="true" className="text-zinc-600">·</span>
                <span className="inline-flex items-center gap-1.5">
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      wsStatus.sevenTvWs || wsStatus.bttvWs ? 'bg-emerald-500' : 'bg-zinc-600'
                    }`}
                  />
                  7TV {wsStatus.sevenTvWs ? 'WS' : '—'} · BTTV {wsStatus.bttvWs ? 'WS' : '—'}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setIrcEnabled((v) => !v)}
                  className={`h-8 px-3 rounded-md border text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                    ircEnabled
                      ? 'bg-emerald-600/20 border-emerald-500/40 text-emerald-300'
                      : 'bg-[#141920] border-white/10 text-zinc-300 hover:border-white/25'
                  }`}
                >
                  <Radio className="w-3.5 h-3.5" />
                  {ircLabel}
                </button>

                <div className="flex items-center gap-0.5 p-0.5 rounded-md bg-[#141920] border border-white/10">
                  {([
                    ['checker', 'Шахматка'],
                    ['dark', 'Тёмный'],
                    ['light', 'Светлый'],
                  ] as Array<[PreviewBg, string]>).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => setPreviewBg(val)}
                      className={`h-7 px-2.5 rounded text-xs transition-colors whitespace-nowrap ${
                        previewBg === val
                          ? 'bg-zinc-800 text-white'
                          : 'text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {emoteError && (
              <div className="px-4 py-2.5 rounded-md bg-rose-500/10 border border-rose-500/25 text-xs text-rose-200">
                {emoteError}
              </div>
            )}

            {/* Живое окно превью OBS */}
            <div
              className={`relative flex-1 min-h-[260px] lg:min-h-0 rounded-lg border border-white/10 overflow-hidden ${previewBgClass}`}
            >
              <OverlayFeed
                messages={messages}
                config={config}
                emoteMap={emoteMap}
                badgeMap={badgeMap}
                emptyHint={
                  loadingEmotes
                    ? 'Загрузка смайликов канала через прокси…'
                    : 'Сообщений пока нет. Подключите живой чат или отправьте тест ниже.'
                }
              />
            </div>

            {/* Панель отправки тестового сообщения и проверки живых обновлений */}
            <div className="flex flex-col xl:flex-row gap-2.5">
              <form onSubmit={handleSendLocalPreviewMsg} className="flex-1 flex gap-2 min-w-0">
                <input
                  type="text"
                  value={draftMsg}
                  onChange={(e) => setDraftMsg(e.target.value)}
                  placeholder="Напишите сообщение или название смайла для проверки…"
                  className="flex-1 min-w-0 h-9 px-3 rounded-md bg-[#12161C] border border-white/10 text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-violet-500"
                />
                <button
                  type="submit"
                  className="h-9 px-3.5 rounded-md bg-zinc-800 hover:bg-zinc-700 text-zinc-100 text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
                >
                  <Send className="w-3.5 h-3.5" />
                  В чат
                </button>
              </form>

              <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => handleTriggerTestEvent('added', '7tv')}
                  className="h-9 px-2.5 rounded-md bg-[#141920] hover:bg-emerald-600/20 border border-white/10 hover:border-emerald-500/35 text-xs text-zinc-300 hover:text-emerald-300 inline-flex items-center gap-1 transition-colors whitespace-nowrap"
                >
                  <Plus className="w-3.5 h-3.5" />
                  +смайл
                </button>
                <button
                  type="button"
                  onClick={() => handleTriggerTestEvent('updated', '7tv')}
                  className="h-9 px-2.5 rounded-md bg-[#141920] hover:bg-amber-600/20 border border-white/10 hover:border-amber-500/35 text-xs text-zinc-300 hover:text-amber-300 inline-flex items-center gap-1 transition-colors whitespace-nowrap"
                >
                  <Edit3 className="w-3.5 h-3.5" />
                  переим.
                </button>
                <button
                  type="button"
                  onClick={() => handleTriggerTestEvent('removed', '7tv')}
                  className="h-9 px-2.5 rounded-md bg-[#141920] hover:bg-rose-600/20 border border-white/10 hover:border-rose-500/35 text-xs text-zinc-300 hover:text-rose-300 inline-flex items-center gap-1 transition-colors whitespace-nowrap"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  удалён
                </button>
                <button
                  type="button"
                  onClick={() => setMessages([])}
                  className="h-9 px-2.5 rounded-md bg-[#141920] hover:bg-zinc-800 border border-white/10 text-xs text-zinc-400 hover:text-zinc-200 transition-colors whitespace-nowrap"
                >
                  Очистить
                </button>
              </div>
            </div>
          </main>
        </div>
      )}

      {tab === 'emotes' && (
        <main className="flex-1 min-h-0 overflow-y-auto">
          <EmotesAndEventsTab
            data={emoteData}
            loading={loadingEmotes}
            error={emoteError}
            wsStatus={wsStatus}
            sseConnected={sseConnected}
            onRefresh={refreshEmotes}
            onTriggerTestEvent={handleTriggerTestEvent}
          />
        </main>
      )}

      {tab === 'cache' && (
        <main className="flex-1 min-h-0 overflow-y-auto">
          <CacheStatusTab />
        </main>
      )}

      {tab === 'deploy' && (
        <main className="flex-1 min-h-0 overflow-y-auto">
          <DeployGuideTab />
        </main>
      )}
    </div>
  );
}
