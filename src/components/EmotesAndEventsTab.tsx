import { useMemo, useState } from 'react';
import { Plus, RefreshCw, Search, Trash2, Edit3 } from 'lucide-react';
import type {
  ChannelEmotesResponse,
  EmoteChangeType,
  EmoteProvider,
  EmoteScope,
} from '../shared/types';
import { formatClock } from '../lib/overlayUrl';
import { EmoteImage } from './EmoteImage';

interface EmotesAndEventsTabProps {
  data: ChannelEmotesResponse | null;
  loading: boolean;
  error: string | null;
  wsStatus: { sevenTvWs: boolean; bttvWs: boolean };
  sseConnected: boolean;
  onRefresh: () => void;
  onTriggerTestEvent: (type: EmoteChangeType, provider: EmoteProvider) => Promise<void>;
}

export function EmotesAndEventsTab({
  data,
  loading,
  error,
  wsStatus,
  sseConnected,
  onRefresh,
  onTriggerTestEvent,
}: EmotesAndEventsTabProps) {
  const [query, setQuery] = useState('');
  const [providerFilter, setProviderFilter] = useState<'all' | '7tv' | 'bttv' | 'ffz'>('all');
  const [scopeFilter, setScopeFilter] = useState<'all' | EmoteScope>('channel');
  const [testProvider, setTestProvider] = useState<'7tv' | 'bttv' | 'ffz'>('7tv');
  const [sendingTest, setSendingTest] = useState(false);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (data?.emotes ?? []).filter((e) => {
      if (providerFilter !== 'all' && e.provider !== providerFilter) return false;
      if (scopeFilter !== 'all' && e.scope !== scopeFilter) return false;
      if (q && !e.name.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [data?.emotes, providerFilter, scopeFilter, query]);

  const handleTest = async (type: EmoteChangeType) => {
    setSendingTest(true);
    try {
      await onTriggerTestEvent(type, testProvider);
    } finally {
      setSendingTest(false);
    }
  };

  return (
    <div className="p-6 max-w-[1200px] mx-auto space-y-8">
      {/* Живые подписки на обновления (как в Chatterino) */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-lg font-semibold text-zinc-100">
              Лента изменений смайликов
            </h2>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-zinc-400">
              <span className="inline-flex items-center gap-1.5">
                <span
                  className={`w-2 h-2 rounded-full ${
                    wsStatus.sevenTvWs ? 'bg-emerald-500' : 'bg-zinc-600'
                  }`}
                />
                7TV EventAPI: {wsStatus.sevenTvWs ? 'подключено' : 'ожидание'}
              </span>
              <span aria-hidden="true" className="text-zinc-600">·</span>
              <span className="inline-flex items-center gap-1.5">
                <span
                  className={`w-2 h-2 rounded-full ${
                    wsStatus.bttvWs ? 'bg-emerald-500' : 'bg-zinc-600'
                  }`}
                />
                BTTV WS: {wsStatus.bttvWs ? 'подключено' : 'ожидание'}
              </span>
              <span aria-hidden="true" className="text-zinc-600">·</span>
              <span>FFZ: опрос каждые 5 мин.</span>
              <span aria-hidden="true" className="text-zinc-600">·</span>
              <span className={sseConnected ? 'text-emerald-400' : 'text-zinc-500'}>
                SSE: {sseConnected ? 'активен' : 'нет связи'}
              </span>
            </div>
          </div>

          {/* Ручной тест событий через реальный SSE-канал */}
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={testProvider}
              onChange={(e) => setTestProvider(e.target.value as '7tv' | 'bttv' | 'ffz')}
              className="h-8 px-2.5 rounded-md bg-[#141920] border border-white/10 text-xs text-zinc-200 focus:outline-none focus:border-violet-500"
            >
              <option value="7tv">7TV</option>
              <option value="bttv">BTTV</option>
              <option value="ffz">FFZ</option>
            </select>
            <button
              type="button"
              disabled={sendingTest}
              onClick={() => handleTest('added')}
              className="h-8 px-3 rounded-md bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/30 text-emerald-300 text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              Тест: добавлен
            </button>
            <button
              type="button"
              disabled={sendingTest}
              onClick={() => handleTest('updated')}
              className="h-8 px-3 rounded-md bg-amber-600/20 hover:bg-amber-600/30 border border-amber-500/30 text-amber-300 text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
            >
              <Edit3 className="w-3.5 h-3.5" />
              Тест: переименован
            </button>
            <button
              type="button"
              disabled={sendingTest}
              onClick={() => handleTest('removed')}
              className="h-8 px-3 rounded-md bg-rose-600/20 hover:bg-rose-600/30 border border-rose-500/30 text-rose-300 text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Тест: удалён
            </button>
          </div>
        </div>

        <div className="bg-[#12161C] border border-white/[0.08] rounded-lg divide-y divide-white/[0.06] overflow-hidden">
          {!data || data.recentEvents.length === 0 ? (
            <div className="px-5 py-8 text-sm text-zinc-400">
              Событий пока нет. Когда модераторы канала добавят, переименуют или удалят смайл в 7TV/BTTV,
              он сразу появится здесь и мгновенно обновится в открытых оверлеях OBS.
              Для проверки цепочки используйте кнопки теста выше.
            </div>
          ) : (
            data.recentEvents.slice(0, 15).map((ev) => {
              const label =
                ev.type === 'added'
                  ? 'Добавлен'
                  : ev.type === 'removed'
                    ? 'Удалён'
                    : 'Переименован';
              const tone =
                ev.type === 'added'
                  ? 'text-emerald-400'
                  : ev.type === 'removed'
                    ? 'text-rose-400'
                    : 'text-amber-400';

              return (
                <div
                  key={ev.eventId}
                  className="px-4 py-2.5 flex items-center justify-between gap-4 hover:bg-white/[0.02]"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="font-mono text-xs text-zinc-500 tabular-nums shrink-0">
                      {formatClock(ev.timestamp)}
                    </span>
                    <EmoteImage
                      src={ev.emote.proxyPath}
                      alt={ev.emote.name}
                      provider={ev.provider}
                      heightPx={26}
                      className={ev.type === 'removed' ? 'opacity-50 grayscale' : ''}
                    />
                    <div className="text-sm text-zinc-200 truncate">
                      <span className={`font-medium ${tone}`}>{label}</span>
                      <span aria-hidden="true" className="mx-1.5 text-zinc-600">·</span>
                      {ev.type === 'updated' && ev.oldName ? (
                        <span className="font-mono">
                          {ev.oldName} <span className="text-zinc-500">→</span> {ev.emote.name}
                        </span>
                      ) : (
                        <span className="font-mono">{ev.emote.name}</span>
                      )}
                      {ev.simulated && (
                        <span className="ml-2 text-xs text-zinc-500">(ручной тест)</span>
                      )}
                    </div>
                  </div>

                  <div className="text-xs text-zinc-500 whitespace-nowrap shrink-0 flex items-center gap-2">
                    <span className="font-mono uppercase">{ev.provider}</span>
                    {ev.actor && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{ev.actor}</span>
                      </>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </section>

      {/* Каталог загруженных смайликов */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5">
            <h2 className="text-lg font-semibold text-zinc-100">
              Кешированные смайлики канала {data?.displayName ?? ''}
            </h2>
            <p className="text-xs text-zinc-500 tabular-nums">
              Показано {filtered.length} из {data?.emotes.length ?? 0} смайлов · все изображения отдаются через /emotes/
            </p>
          </div>

          <button
            type="button"
            disabled={loading}
            onClick={onRefresh}
            className="h-9 px-3.5 rounded-md bg-zinc-800 hover:bg-zinc-700 disabled:opacity-60 text-zinc-100 text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Пересинхронизировать
          </button>
        </div>

        {data?.warnings && data.warnings.length > 0 && (
          <div className="px-4 py-3 rounded-md bg-amber-500/10 border border-amber-500/25 text-xs text-amber-200 space-y-1">
            {data.warnings.map((w, i) => (
              <div key={i}>{w}</div>
            ))}
          </div>
        )}

        {error && (
          <div className="px-4 py-3 rounded-md bg-rose-500/10 border border-rose-500/25 text-sm text-rose-200">
            {error}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-3">
          <div className="relative flex-1 min-w-[220px] max-w-sm">
            <Search className="w-4 h-4 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Поиск по названию смайла…"
              className="w-full h-9 pl-9 pr-3 rounded-md bg-[#12161C] border border-white/10 text-sm text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-violet-500"
            />
          </div>

          <div className="flex items-center gap-1 p-1 rounded-md bg-[#12161C] border border-white/10">
            {([
              ['all', 'Все'],
              ['7tv', '7TV'],
              ['bttv', 'BTTV'],
              ['ffz', 'FFZ'],
            ] as const).map(([val, label]) => (
              <button
                key={val}
                type="button"
                onClick={() => setProviderFilter(val)}
                className={`h-7 px-3 rounded text-xs font-medium transition-colors whitespace-nowrap ${
                  providerFilter === val
                    ? 'bg-zinc-800 text-white'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1 p-1 rounded-md bg-[#12161C] border border-white/10">
            {([
              ['channel', 'Канал'],
              ['global', 'Глобальные'],
              ['all', 'Все'],
            ] as const).map(([val, label]) => (
              <button
                key={val}
                type="button"
                onClick={() => setScopeFilter(val)}
                className={`h-7 px-3 rounded text-xs font-medium transition-colors whitespace-nowrap ${
                  scopeFilter === val
                    ? 'bg-zinc-800 text-white'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {loading && !data ? (
          <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8 gap-2.5">
            {Array.from({ length: 16 }).map((_, i) => (
              <div
                key={i}
                className="h-24 rounded-md bg-[#12161C] border border-white/[0.06] animate-pulse"
              />
            ))}
          </div>
        ) : filtered.length === 0 ? (
          <div className="px-6 py-10 text-center bg-[#12161C] border border-white/[0.08] rounded-lg text-sm text-zinc-400">
            Смайлики по выбранным фильтрам не найдены.
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8 gap-2.5">
            {filtered.slice(0, 120).map((emote) => (
              <div
                key={`${emote.provider}-${emote.scope}-${emote.id}`}
                className="p-3 rounded-md bg-[#12161C] border border-white/[0.07] hover:border-white/20 flex flex-col items-center justify-between gap-2 transition-colors"
              >
                <div className="h-11 flex items-center justify-center">
                  <EmoteImage
                    src={emote.proxyPath}
                    alt={emote.name}
                    provider={emote.provider}
                    heightPx={38}
                  />
                </div>
                <div className="w-full text-center min-w-0">
                  <div className="text-xs font-medium text-zinc-200 truncate" title={emote.name}>
                    {emote.name}
                  </div>
                  <div className="text-[10px] font-mono text-zinc-500 mt-0.5 uppercase">
                    {emote.provider}
                    {emote.zeroWidth ? ' · ZW' : ''}
                    {emote.animated ? ' · ANIM' : ''}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
