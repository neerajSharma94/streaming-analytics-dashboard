import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { LiveSnapshot, LiveTailEvent, Notification } from '@driftline/shared';
import { getShareToken } from '../api/client';

type TailListener = (events: LiveTailEvent[]) => void;

interface LiveContextValue {
  snapshot: LiveSnapshot | null;
  connected: boolean;
  subscribeTail: (fn: TailListener) => () => void;
  lastNotification: Notification | null;
}

const LiveContext = createContext<LiveContextValue>({
  snapshot: null,
  connected: false,
  subscribeTail: () => () => undefined,
  lastNotification: null,
});

/**
 * One EventSource per open project, shared by every component on the page:
 * the server pushes a snapshot each second, coalesced tail events, and alert
 * notifications. EventSource reconnects on its own (server sends retry: 3000).
 */
export function LiveProvider({ projectId, children }: { projectId: number; children: ReactNode }) {
  const [snapshot, setSnapshot] = useState<LiveSnapshot | null>(null);
  const [connected, setConnected] = useState(false);
  const [lastNotification, setLastNotification] = useState<Notification | null>(null);
  const listeners = useRef(new Set<TailListener>());
  const qc = useQueryClient();

  useEffect(() => {
    if (typeof EventSource === 'undefined') return;
    const token = getShareToken();
    const es = new EventSource(`/api/projects/${projectId}/stream${token ? `?share=${encodeURIComponent(token)}` : ''}`);
    es.onopen = () => setConnected(true);
    es.onerror = () => setConnected(false);
    es.addEventListener('snapshot', (e) => {
      setSnapshot(JSON.parse((e as MessageEvent<string>).data) as LiveSnapshot);
      setConnected(true);
    });
    es.addEventListener('tail', (e) => {
      const events = JSON.parse((e as MessageEvent<string>).data) as LiveTailEvent[];
      for (const fn of listeners.current) fn(events);
    });
    es.addEventListener('notification', (e) => {
      const n = JSON.parse((e as MessageEvent<string>).data) as Notification;
      setLastNotification(n);
      void qc.invalidateQueries({ queryKey: ['notifications', projectId] });
      void qc.invalidateQueries({ queryKey: ['rules', projectId] });
      void qc.invalidateQueries({ queryKey: ['alert-events', projectId] });
    });
    return () => {
      es.close();
      setConnected(false);
      setSnapshot(null);
    };
  }, [projectId, qc]);

  const value: LiveContextValue = {
    snapshot,
    connected,
    lastNotification,
    subscribeTail: (fn) => {
      listeners.current.add(fn);
      return () => listeners.current.delete(fn);
    },
  };
  return <LiveContext.Provider value={value}>{children}</LiveContext.Provider>;
}

export function useLive(): LiveContextValue {
  return useContext(LiveContext);
}
