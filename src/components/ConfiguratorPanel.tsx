import { useEffect, useState } from 'react';
import { Check, Copy, ExternalLink, RefreshCw } from 'lucide-react';
import type {
  AnimationStyle,
  BackdropStyle,
  OverlayConfig,
  OverlayFont,
} from '../shared/types';

type SidebarSection = 'channel' | 'style' | 'filters';

interface ConfiguratorPanelProps {
  config: OverlayConfig;
  onChange: (patch: Partial<OverlayConfig>) => void;
  onChannelCommit: (channel: string) => void;
  loadingEmotes: boolean;
  overlayUrl: string;
  configShareUrl: string;
  onCopyUrl: (url: string, label: string) => void;
  copiedLabel: string | null;
}

function ToggleRow({
  label,
  checked,
  onChange,
  description,
}: {
  label: string;
  checked: boolean;
  onChange: (val: boolean) => void;
  description?: string;
}) {
  return (
    <label className="flex items-start justify-between gap-3 py-1.5 cursor-pointer select-none">
      <div className="min-w-0">
        <div className="text-[13px] text-zinc-200 leading-snug">{label}</div>
        {description && (
          <div className="text-[11px] text-zinc-500 leading-snug mt-0.5">{description}</div>
        )}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className={`relative mt-0.5 inline-flex h-5 w-9 shrink-0 rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-violet-500 ${
          checked ? 'bg-violet-600' : 'bg-zinc-700'
        }`}
      >
        <span
          className={`inline-block h-4 w-4 rounded-full bg-white transform transition-transform mt-0.5 ${
            checked ? 'translate-x-4.5' : 'translate-x-0.5'
          }`}
        />
      </button>
    </label>
  );
}

export function ConfiguratorPanel({
  config,
  onChange,
  onChannelCommit,
  loadingEmotes,
  overlayUrl,
  configShareUrl,
  onCopyUrl,
  copiedLabel,
}: ConfiguratorPanelProps) {
  const [section, setSection] = useState<SidebarSection>('channel');
  const [channelDraft, setChannelDraft] = useState(config.channel);
  const [botDraft, setBotDraft] = useState(config.botList.join(', '));

  useEffect(() => {
    setChannelDraft(config.channel);
  }, [config.channel]);

  const submitChannel = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = channelDraft.trim().toLowerCase().replace(/^#/, '');
    if (/^[a-z0-9_]{2,32}$/.test(clean)) {
      onChange({ channel: clean });
      onChannelCommit(clean);
    }
  };

  return (
    <aside className="w-full lg:w-[320px] shrink-0 lg:h-full flex flex-col bg-[#12161C] border-b lg:border-b-0 lg:border-r border-white/[0.07] overflow-hidden">
      {/* Верхняя часть: выбор канала + переключатель разделов */}
      <div className="shrink-0 p-4 pb-3 space-y-3 border-b border-white/[0.06]">
        <form onSubmit={submitChannel} className="flex gap-2">
          <input
            type="text"
            value={channelDraft}
            onChange={(e) => setChannelDraft(e.target.value)}
            placeholder="ник_стримера"
            aria-label="Канал Twitch"
            className="flex-1 min-w-0 h-9 px-3 rounded-md bg-[#0C0F14] border border-white/10 text-sm text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-violet-500 font-mono"
          />
          <button
            type="submit"
            disabled={loadingEmotes}
            className="h-9 px-3 rounded-md bg-violet-600 hover:bg-violet-500 disabled:opacity-60 text-white text-xs font-medium transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingEmotes ? 'animate-spin' : ''}`} />
            Загрузить
          </button>
        </form>

        <div className="grid grid-cols-3 gap-1 p-1 rounded-md bg-[#0C0F14] border border-white/10">
          {([
            ['channel', 'Смайлы'],
            ['style', 'Оформление'],
            ['filters', 'Фильтры'],
          ] as Array<[SidebarSection, string]>).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setSection(id)}
              className={`h-7 rounded text-xs font-medium transition-colors whitespace-nowrap ${
                section === id
                  ? 'bg-zinc-800 text-white'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Средняя часть: выбранная секция настроек */}
      <div className="flex-1 min-h-0 overflow-y-auto px-4 py-3">
        {section === 'channel' && (
          <section className="space-y-1.5">
            <ToggleRow
              label="7TV"
              description="Живые обновления через EventAPI WS"
              checked={config.enable7tv}
              onChange={(enable7tv) => onChange({ enable7tv })}
            />
            <ToggleRow
              label="BetterTTV (BTTV)"
              description="Живые обновления через EventAPI WS"
              checked={config.enableBttv}
              onChange={(enableBttv) => onChange({ enableBttv })}
            />
            <ToggleRow
              label="FrankerFaceZ (FFZ)"
              description="Сравнение изменений каждые 5 мин."
              checked={config.enableFfz}
              onChange={(enableFfz) => onChange({ enableFfz })}
            />
            <ToggleRow
              label="Стандартные Twitch"
              checked={config.enableTwitchEmotes}
              onChange={(enableTwitchEmotes) => onChange({ enableTwitchEmotes })}
            />
            <hr className="border-white/[0.06] my-2" />
            <ToggleRow
              label="Показывать изменения в чате"
              description="Системные строки как в Chatterino"
              checked={config.showEmoteEvents}
              onChange={(showEmoteEvents) => onChange({ showEmoteEvents })}
            />
            <ToggleRow
              label="Подписи провайдера"
              checked={config.showProviderHints}
              onChange={(showProviderHints) => onChange({ showProviderHints })}
            />
          </section>
        )}

        {section === 'style' && (
          <section className="space-y-3">
            <div className="space-y-1">
              <div className="flex items-center justify-between text-xs text-zinc-400">
                <span>Размер шрифта</span>
                <span className="font-mono tabular-nums text-zinc-200">{config.fontSize} px</span>
              </div>
              <input
                type="range"
                min={12}
                max={36}
                step={1}
                value={config.fontSize}
                onChange={(e) => onChange({ fontSize: Number(e.target.value) })}
                className="w-full accent-violet-500"
              />
            </div>

            <div className="space-y-1">
              <div className="flex items-center justify-between text-xs text-zinc-400">
                <span>Масштаб смайликов</span>
                <span className="font-mono tabular-nums text-zinc-200">
                  {config.emoteScale.toFixed(1)}×
                </span>
              </div>
              <input
                type="range"
                min={1}
                max={2.6}
                step={0.1}
                value={config.emoteScale}
                onChange={(e) => onChange({ emoteScale: Number(e.target.value) })}
                className="w-full accent-violet-500"
              />
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div className="space-y-1">
                <span className="text-xs text-zinc-400">Шрифт</span>
                <select
                  value={config.fontFamily}
                  onChange={(e) => onChange({ fontFamily: e.target.value as OverlayFont })}
                  className="w-full h-8 px-2 rounded-md bg-[#0C0F14] border border-white/10 text-xs text-zinc-100 focus:outline-none focus:border-violet-500"
                >
                  <option value="manrope">Manrope</option>
                  <option value="jetbrains">JetBrains Mono</option>
                  <option value="system">Системный</option>
                </select>
              </div>
              <div className="space-y-1">
                <span className="text-xs text-zinc-400">Анимация</span>
                <select
                  value={config.animation}
                  onChange={(e) => onChange({ animation: e.target.value as AnimationStyle })}
                  className="w-full h-8 px-2 rounded-md bg-[#0C0F14] border border-white/10 text-xs text-zinc-100 focus:outline-none focus:border-violet-500"
                >
                  <option value="slide-up">Снизу вверх</option>
                  <option value="slide-left">Слева направо</option>
                  <option value="fade">Проявление</option>
                  <option value="none">Без анимации</option>
                </select>
              </div>
            </div>

            <div className="space-y-1">
              <span className="text-xs text-zinc-400">Подложка</span>
              <div className="grid grid-cols-3 gap-1 p-1 rounded-md bg-[#0C0F14] border border-white/10">
                {([
                  ['card', 'Карточка'],
                  ['shadow', 'Тень'],
                  ['none', 'Чисто'],
                ] as Array<[BackdropStyle, string]>).map(([val, label]) => (
                  <button
                    key={val}
                    type="button"
                    onClick={() => onChange({ backdrop: val })}
                    className={`h-7 rounded text-xs font-medium transition-colors whitespace-nowrap ${
                      config.backdrop === val
                        ? 'bg-zinc-800 text-white'
                        : 'text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {config.backdrop === 'card' && (
              <div className="space-y-1">
                <div className="flex items-center justify-between text-xs text-zinc-400">
                  <span>Плотность подложки</span>
                  <span className="font-mono tabular-nums text-zinc-200">
                    {config.backdropOpacity}%
                  </span>
                </div>
                <input
                  type="range"
                  min={10}
                  max={90}
                  step={5}
                  value={config.backdropOpacity}
                  onChange={(e) => onChange({ backdropOpacity: Number(e.target.value) })}
                  className="w-full accent-violet-500"
                />
              </div>
            )}

            <div className="space-y-0.5 pt-1 border-t border-white/[0.06]">
              <ToggleRow
                label="Показывать бейджи"
                checked={config.showBadges}
                onChange={(showBadges) => onChange({ showBadges })}
              />
              <ToggleRow
                label="Показывать время"
                checked={config.showTimestamps}
                onChange={(showTimestamps) => onChange({ showTimestamps })}
              />
              <ToggleRow
                label="Прижимать чат вниз"
                checked={config.alignBottom}
                onChange={(alignBottom) => onChange({ alignBottom })}
              />
            </div>
          </section>
        )}

        {section === 'filters' && (
          <section className="space-y-3">
            <div className="space-y-1">
              <div className="flex items-center justify-between text-xs text-zinc-400">
                <span>Исчезновение сообщений</span>
                <span className="font-mono tabular-nums text-zinc-200">
                  {config.fadeSeconds === 0 ? 'выкл.' : `${config.fadeSeconds} сек.`}
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={60}
                step={5}
                value={config.fadeSeconds}
                onChange={(e) => onChange({ fadeSeconds: Number(e.target.value) })}
                className="w-full accent-violet-500"
              />
            </div>

            <div className="space-y-1">
              <div className="flex items-center justify-between text-xs text-zinc-400">
                <span>Лимит сообщений в DOM</span>
                <span className="font-mono tabular-nums text-zinc-200">{config.maxMessages}</span>
              </div>
              <input
                type="range"
                min={10}
                max={80}
                step={5}
                value={config.maxMessages}
                onChange={(e) => onChange({ maxMessages: Number(e.target.value) })}
                className="w-full accent-violet-500"
              />
            </div>

            <hr className="border-white/[0.06]" />

            <div className="space-y-1.5">
              <ToggleRow
                label="Скрывать !команды"
                checked={config.hideCommands}
                onChange={(hideCommands) => onChange({ hideCommands })}
              />
              <ToggleRow
                label="Скрывать ботов"
                checked={config.hideBots}
                onChange={(hideBots) => onChange({ hideBots })}
              />
              {config.hideBots && (
                <div className="pt-1 space-y-1">
                  <span className="text-[11px] text-zinc-500">Список ботов через запятую</span>
                  <input
                    type="text"
                    value={botDraft}
                    onChange={(e) => {
                      const val = e.target.value;
                      setBotDraft(val);
                      const list = val
                        .split(',')
                        .map((s) => s.trim().toLowerCase())
                        .filter((s) => /^[a-z0-9_]{2,32}$/.test(s));
                      onChange({ botList: list });
                    }}
                    onBlur={() => {
                      setBotDraft(config.botList.join(', '));
                    }}
                    placeholder="nightbot, streamelements"
                    className="w-full h-8 px-2.5 rounded-md bg-[#0C0F14] border border-white/10 text-xs font-mono text-zinc-300 focus:outline-none focus:border-violet-500"
                  />
                </div>
              )}
            </div>
          </section>
        )}
      </div>

      {/* Нижняя закреплённая часть: прямые stateless-ссылки */}
      <div className="shrink-0 p-4 pt-3 space-y-2.5 border-t border-white/[0.06] bg-[#10141A]">
        <div className="space-y-1">
          <div className="flex items-center justify-between text-[11px] text-zinc-400">
            <span>URL для Browser Source в OBS</span>
            <span className="text-zinc-500">без БД</span>
          </div>
          <div className="flex items-center gap-1.5">
            <input
              type="text"
              readOnly
              value={overlayUrl}
              className="flex-1 min-w-0 h-8 px-2.5 rounded-md bg-[#0C0F14] border border-white/10 text-[11px] font-mono text-zinc-300"
            />
            <button
              type="button"
              onClick={() => onCopyUrl(overlayUrl, 'obs')}
              title="Копировать ссылку для OBS"
              className="h-8 w-8 shrink-0 rounded-md bg-violet-600 hover:bg-violet-500 text-white inline-flex items-center justify-center transition-colors"
            >
              {copiedLabel === 'obs' ? (
                <Check className="w-3.5 h-3.5" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
            </button>
            <a
              href={overlayUrl}
              target="_blank"
              rel="noreferrer"
              title="Открыть оверлей в новой вкладке"
              className="h-8 w-8 shrink-0 rounded-md bg-zinc-800 hover:bg-zinc-700 text-zinc-200 inline-flex items-center justify-center transition-colors"
            >
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          </div>
        </div>

        <div className="space-y-1">
          <div className="text-[11px] text-zinc-500">Ссылка на настройки в конструкторе</div>
          <div className="flex items-center gap-1.5">
            <input
              type="text"
              readOnly
              value={configShareUrl}
              className="flex-1 min-w-0 h-8 px-2.5 rounded-md bg-[#0C0F14] border border-white/10 text-[11px] font-mono text-zinc-400"
            />
            <button
              type="button"
              onClick={() => onCopyUrl(configShareUrl, 'share')}
              title="Копировать ссылку на конструктор с настройками"
              className="h-8 w-8 shrink-0 rounded-md bg-zinc-800 hover:bg-zinc-700 text-zinc-200 inline-flex items-center justify-center transition-colors"
            >
              {copiedLabel === 'share' ? (
                <Check className="w-3.5 h-3.5 text-emerald-400" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
            </button>
          </div>
        </div>
      </div>
    </aside>
  );
}
