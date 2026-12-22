import { useState } from 'react';
import { Check, Copy } from 'lucide-react';

function CodeSnippet({
  title,
  code,
  note,
}: {
  title: string;
  code: string;
  note?: string;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    navigator.clipboard.writeText(code).catch(() => undefined);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-medium text-zinc-200">{title}</h3>
        <button
          type="button"
          onClick={handleCopy}
          className="h-7 px-2.5 rounded bg-zinc-800 hover:bg-zinc-700 text-xs text-zinc-200 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
        >
          {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
          {copied ? 'Скопировано' : 'Копировать'}
        </button>
      </div>
      {note && <p className="text-xs text-zinc-400 leading-relaxed">{note}</p>}
      <pre className="p-4 rounded-lg bg-[#0C0F14] border border-white/[0.08] text-xs font-mono text-zinc-300 overflow-x-auto leading-relaxed">
        {code}
      </pre>
    </div>
  );
}

export function DeployGuideTab() {
  const [domain, setDomain] = useState('chat.example.com');
  const [dockerNet, setDockerNet] = useState('tunnel_net');
  const [cacheLimitMb, setCacheLimitMb] = useState('2048');

  const safeDomain = domain.trim() || 'chat.example.com';
  const safeNet = dockerNet.trim() || 'tunnel_net';
  const maxBytes = Math.max(256, Number(cacheLimitMb) || 2048) * 1024 * 1024;

  const ingressSnippet = `# Добавьте в блок ingress вашего СУЩЕСТВУЮЩЕГО cloudflared config.yml
# (строго ДО финального правила http_status:404)
ingress:
  - hostname: ${safeDomain}
    service: http://emoterelay:3000
    originRequest:
      noTLSVerify: true
      keepAliveTimeout: 90s
  # ... ваши текущие сервисы ...
  - service: http_status:404`;

  const composeSnippet = `# docker-compose.yml на VPS (порты наружу НЕ открываем!)
services:
  emoterelay:
    build: .
    container_name: emoterelay
    restart: unless-stopped
    environment:
      NODE_ENV: production
      PORT: "3000"
      CACHE_MAX_BYTES: "${maxBytes}"
    volumes:
      - ./data:/app/data
    networks:
      - ${safeNet}
    healthcheck:
      test: ["CMD", "wget", "-qO-", "http://127.0.0.1:3000/api/health"]
      interval: 30s
      timeout: 5s
      retries: 3

networks:
  ${safeNet}:
    external: true # та же Docker-сеть, где уже крутится ваш cloudflared`;

  const dockerfileSnippet = `FROM node:22-alpine AS builder
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package*.json ./
RUN npm ci --omit=dev
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/server.js ./server.js
VOLUME ["/app/data"]
EXPOSE 3000
CMD ["node", "server.js"]`;

  const cfRulesSnippet = `Правило 1 — Кеш файлов смайликов и значков (Edge + Browser):
  Условие: (http.host eq "${safeDomain}" and (starts_with(http.request.uri.path, "/emotes/") or starts_with(http.request.uri.path, "/badges/")))
  Действие: Eligible for cache
            Edge TTL: Override -> 1 month
            Browser TTL: Respect origin (immutable, 1 year)

Правило 2 — НЕ кешировать SSE-поток живых обновлений:
  Условие: (http.host eq "${safeDomain}" and ends_with(http.request.uri.path, "/events"))
  Действие: Bypass cache

Правило 3 — Rate Limiting (защита от перебора каналов):
  Условие: (http.host eq "${safeDomain}" and http.request.uri.path contains "/refresh")
  Лимит: 10 запросов / 1 мин на IP`;

  return (
    <div className="p-6 max-w-[1000px] mx-auto space-y-8">
      <div className="space-y-2">
        <h2 className="text-lg font-semibold text-zinc-100">
          Вынос на VPS через ваш существующий Cloudflare Tunnel
        </h2>
        <p className="text-sm text-zinc-400 leading-relaxed max-w-2xl">
          Указывать новый туннель не нужно — достаточно добавить поддомен в текущий{' '}
          <span className="font-mono text-zinc-300">cloudflared</span> и подключить контейнер EmoteRelay
          в ту же внутреннюю Docker-сеть. Входящие порты на VPS остаются закрытыми.
        </p>
      </div>

      {/* Параметры генерации сниппетов */}
      <div className="grid sm:grid-cols-3 gap-4 p-4 rounded-lg bg-[#12161C] border border-white/[0.08]">
        <label className="space-y-1.5">
          <span className="text-xs text-zinc-400">Поддомен в Cloudflare</span>
          <input
            type="text"
            value={domain}
            onChange={(e) => setDomain(e.target.value)}
            className="w-full h-9 px-3 rounded-md bg-[#0C0F14] border border-white/10 text-xs font-mono text-zinc-100 focus:outline-none focus:border-violet-500"
          />
        </label>
        <label className="space-y-1.5">
          <span className="text-xs text-zinc-400">Docker-сеть туннеля</span>
          <input
            type="text"
            value={dockerNet}
            onChange={(e) => setDockerNet(e.target.value)}
            className="w-full h-9 px-3 rounded-md bg-[#0C0F14] border border-white/10 text-xs font-mono text-zinc-100 focus:outline-none focus:border-violet-500"
          />
        </label>
        <label className="space-y-1.5">
          <span className="text-xs text-zinc-400">Лимит кеша на диске (МБ)</span>
          <input
            type="number"
            min={256}
            max={20480}
            value={cacheLimitMb}
            onChange={(e) => setCacheLimitMb(e.target.value)}
            className="w-full h-9 px-3 rounded-md bg-[#0C0F14] border border-white/10 text-xs font-mono text-zinc-100 tabular-nums focus:outline-none focus:border-violet-500"
          />
        </label>
      </div>

      <div className="space-y-6">
        <CodeSnippet
          title="1. Маршрут в существующем Cloudflare Tunnel"
          note="Если управляете туннелем через Zero Trust Dashboard вместо config.yml — просто добавьте Public Hostname со ссылкой http://emoterelay:3000."
          code={ingressSnippet}
        />

        <CodeSnippet
          title="2. Docker Compose рядом с вашим туннелем"
          note="Директория ./data сохраняет кеш картинок и снапшоты каналов между перезапусками контейнера."
          code={composeSnippet}
        />

        <CodeSnippet title="3. Dockerfile (Node.js 22)" code={dockerfileSnippet} />

        <CodeSnippet
          title="4. Cache Rules и лимиты в Cloudflare"
          note="Правило для /events критично: SSE-поток живых изменений смайлов не должен буферизироваться или кешироваться."
          code={cfRulesSnippet}
        />
      </div>
    </div>
  );
}
