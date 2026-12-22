import { useEffect, useMemo, useState } from 'react';
import type { BadgeRecord, ChannelBadgesResponse } from '../shared/types';

export function useChannelBadges(channel: string) {
  const [data, setData] = useState<ChannelBadgesResponse | null>(null);
  const cleanChannel = channel.trim().toLowerCase().replace(/^#/, '');

  useEffect(() => {
    if (!/^[a-z0-9_]{2,32}$/.test(cleanChannel)) return;

    let cancelled = false;
    fetch(`/api/channels/${encodeURIComponent(cleanChannel)}/badges`)
      .then(async (res) => {
        if (!res.ok) return null;
        return (await res.json()) as ChannelBadgesResponse;
      })
      .then((json) => {
        if (!cancelled && json) {
          setData(json);
        }
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
    };
  }, [cleanChannel]);

  const badgeMap = useMemo(() => {
    const map = new Map<string, BadgeRecord>();
    if (!data) return map;
    for (const b of data.global) {
      map.set(b.key, b);
    }
    // Channel-specific badges (e.g. custom subscriber badges) override global ones
    for (const b of data.channelBadges) {
      map.set(b.key, b);
    }
    return map;
  }, [data]);

  return { badgeMap, badgesData: data };
}
