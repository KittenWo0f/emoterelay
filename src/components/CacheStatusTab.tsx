import { useCallback, useEffect, useState } from 'react';
import { RefreshCw, Trash2 } from 'lucide-react';
import type { CacheStats } from '../shared/types';
import { formatBytes, formatRelativeTime, formatUptime } from '../lib/overlayUrl';

export function CacheStatusTab() {
  const [stats, setStats] = useState<CacheStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [actionMsg, setActionMsg] = useState<string | null>(null);

  const loadStats = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/cache/stats');
      if (res.ok) {
        setStats((await res.json()) as CacheStats);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadStats();
    const timer = setInterval(loadStats, 5000);
    return () => clearInterval(timer);
  }, [loadStats]);

  const handlePrune = async (mode: 'negative' | 'all') => {
    setActionMsg(null);
    const res = await fetch('/api/cache/prune', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode }),
    });
    if (res.ok) {
      const json = (await res.json()) as { removed: number };
      setActionMsg(
        mode === 'all'
          ? `Удалено файлов из дискового кеша: ${json.removed}`
          : 'Негативный кеш (404/ошибки CDN) очищен.',
      );
      loadStats();
    }
  };

  const totalRequests = (stats?.hits ?? 0) + (stats?.misses ?? 0);
  const hitRate = totalRequests > 0 ? Math.round(((stats?.hits ?? 0) / totalRequests) * 100) : 0;
  const diskPct =
    stats && stats.maxBytes > 0
      ? Math.min(100, Math.round((stats.totalBytes / stats.maxBytes) * 100))
      : 0;

  return (
    <div className="p-6 max-w-[1100px] mx-auto space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <h2 className="text-lg font-semibold text-zinc-100">Состояние прокси-кеша</h2>
          <p className="text-xs text-zinc-400">
            Данные берутся напрямую с Node.js сервера каждые 5 секунд. Загрузка файлов дедуплицируется (singleflight).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={loadStats}
            className="h-9 px-3 rounded-md bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Обновить
          </button>
          <button
            type="button"
            onClick={() => handlePrune('negative')}
            className="h-9 px-3 rounded-md bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-xs font-medium transition-colors whitespace-nowrap"
          >
            Сбросить 404-кеш
          </button>
          <button
            type="button"
            onClick={() => handlePrune('all')}
            className="h-9 px-3 rounded-md bg-rose-600/20 hover:bg-rose-600/30 border border-rose-500/30 text-rose-300 text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Очистить диск
          </button>
        </div>
      </div>

      {actionMsg && (
        <div className="px-4 py-2.5 rounded-md bg-emerald-500/10 border border-emerald-500/25 text-xs text-emerald-300">
          {actionMsg}
        </div>
      )}

      {/* Чистая сетка метрик без вложенных карточек */}
      <div className="grid grid-cols-2 lg:grid-cols-4 border border-white/[0.08] rounded-lg bg-[#12161C] divide-y lg:divide-y-0 lg:divide-x divide-white/[0.07]">
        <div className="p-5 space-y-1">
          <div className="text-xs text-zinc-500">Файлов на диске</div>
          <div className="text-2xl font-semibold font-mono tabular-nums text-zinc-100">
            {stats?.totalFiles ?? 0}
          </div>
          <div className="text-xs text-zinc-500 font-mono tabular-nums">
            {formatBytes(stats?.totalBytes ?? 0)} / {formatBytes(stats?.maxBytes ?? 0)} ({diskPct}%)
          </div>
        </div>

        <div className="p-5 space-y-1">
          <div className="text-xs text-zinc-500">Попаданий в кеш</div>
          <div className="text-2xl font-semibold font-mono tabular-nums text-emerald-400">
            {hitRate}%
          </div>
          <div className="text-xs text-zinc-500 font-mono tabular-nums">
            {stats?.hits ?? 0} hit · {stats?.misses ?? 0} miss
          </div>
        </div>

        <div className="p-5 space-y-1">
          <div className="text-xs text-zinc-500">Очередь прогрева</div>
          <div className="text-2xl font-semibold font-mono tabular-nums text-zinc-100">
            {(stats?.prewarmQueued ?? 0) + (stats?.prewarmActive ?? 0)}
          </div>
          <div className="text-xs text-zinc-500 font-mono tabular-nums">
            в работе: {stats?.prewarmActive ?? 0} · singleflight: {stats?.inFlight ?? 0}
          </div>
        </div>

        <div className="p-5 space-y-1">
          <div className="text-xs text-zinc-500">Ошибки / Аптайм</div>
          <div className="text-2xl font-semibold font-mono tabular-nums text-zinc-100">
            {stats?.upstreamErrors ?? 0}
          </div>
          <div className="text-xs text-zinc-500 font-mono tabular-nums">
            404-кеш: {stats?.negativeCached ?? 0} · {formatUptime(stats?.uptimeSeconds ?? 0)}
          </div>
        </div>
      </div>

      {/* Активные каналы и WebSocket-подключения */}
      <section className="space-y-3">
        <h3 className="text-sm font-semibold text-zinc-200">Отслеживаемые каналы</h3>
        <div className="border border-white/[0.08] rounded-lg bg-[#12161C] overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead>
              <tr className="border-b border-white/[0.07] text-xs text-zinc-500">
                <th className="px-4 py-2.5 font-medium">Канал</th>
                <th className="px-4 py-2.5 font-medium text-right">Twitch ID</th>
                <th className="px-4 py-2.5 font-medium text-right">Смайлов</th>
                <th className="px-4 py-2.5 font-medium text-right">Клиентов SSE</th>
                <th className="px-4 py-2.5 font-medium">7TV WS</th>
                <th className="px-4 py-2.5 font-medium">BTTV WS</th>
                <th className="px-4 py-2.5 font-medium text-right">Посл. событие</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.06]">
              {!stats || stats.watchedChannels.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-6 text-center text-zinc-500 text-xs">
                    Каналы ещё не загружены. Откройте вкладку «Конфигуратор» или «Смайлики и события».
                  </td>
                </tr>
              ) : (
                stats.watchedChannels.map((ch) => (
                  <tr key={ch.channel} className="hover:bg-white/[0.02]">
                    <td className="px-4 py-2.5 font-mono text-zinc-100">{ch.channel}</td>
                    <td className="px-4 py-2.5 font-mono text-xs text-zinc-400 text-right tabular-nums">
                      {ch.twitchId ?? '—'}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-xs text-zinc-200 text-right tabular-nums">
                      {ch.emoteCount}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-xs text-zinc-200 text-right tabular-nums">
                      {ch.subscribers}
                    </td>
                    <td
                      className={`px-4 py-2.5 text-xs ${
                        ch.sevenTvWs ? 'text-emerald-400' : 'text-zinc-500'
                      }`}
                    >
                      {ch.sevenTvWs ? 'онлайн' : 'нет'}
                    </td>
                    <td
                      className={`px-4 py-2.5 text-xs ${
                        ch.bttvWs ? 'text-emerald-400' : 'text-zinc-500'
                      }`}
                    >
                      {ch.bttvWs ? 'онлайн' : 'нет'}
                    </td>
                    <td className="px-4 py-2.5 text-xs text-zinc-400 text-right tabular-nums">
                      {formatRelativeTime(ch.lastEventAt)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Безопасность прокси */}
      <section className="space-y-2 border-t border-white/[0.07] pt-6 text-xs text-zinc-400 leading-relaxed">
        <div className="text-sm font-medium text-zinc-200">Ограничения безопасности прокси</div>
        <p>
          Сервер не принимает произвольные URL-параметры: загрузка разрешена только по строгим путям{' '}
          <span className="font-mono text-zinc-300">/emotes/:provider/:id/:size</span> с проверкой regex ID,
          белым списком хостов (<span className="font-mono text-zinc-300">cdn.7tv.app</span>,{' '}
          <span className="font-mono text-zinc-300">cdn.betterttv.net</span>,{' '}
          <span className="font-mono text-zinc-300">cdn.frankerfacez.com</span>,{' '}
          <span className="font-mono text-zinc-300">static-cdn.jtvnw.net</span>), ограничением MIME-типа
          и лимитом размера 5 МБ на файл.
        </p>
      </section>
    </div>
  );
}
