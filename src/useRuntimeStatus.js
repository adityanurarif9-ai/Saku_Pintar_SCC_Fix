import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api';
import { OPEN_STATUS, parseRuntimeStatus } from './runtime-utils';
import { trace, traceError } from './diagnostics';

const runtimeApi = {
  async load(signal) {
    return parseRuntimeStatus(await api.runtimeStatus(signal));
  },
  async update(enabled, message) {
    return parseRuntimeStatus(await api.setMaintenance(enabled, message));
  },
};

export default function useRuntimeStatus(api = runtimeApi) {
  const [status, setStatus] = useState(OPEN_STATUS);
  const [checked, setChecked] = useState(false);   // a check has completed (success or failure)
  const [loaded, setLoaded] = useState(false);     // a check has succeeded at least once
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const mounted = useRef(false), request = useRef(null), sequence = useRef(0), updating = useRef(false);

  const refresh = useCallback(async () => {
    if (request.current || updating.current) return;
    const controller = new AbortController();
    const revision = ++sequence.current;
    request.current = controller;
    setRefreshing(true);
    trace('runtime.check.start', { revision });
    const timeout = setTimeout(() => controller.abort(), 8000);
    try {
      const next = await api.load(controller.signal);
      if (mounted.current && revision === sequence.current) {
        setStatus(next); setError(''); setLoaded(true);
        trace('runtime.check.end', { ok: true, maintenance: next.maintenance });
      }
    } catch (err) {
      if (mounted.current && revision === sequence.current) {
        // Keep the last known-good status; only surface the error. `loaded` stays
        // false until a real status arrives, so callers can fail-safe on maintenance.
        setError('Status aplikasi belum bisa diperbarui. Periksa koneksi dan coba lagi.');
        traceError('runtime.check.error', err);
      }
    } finally {
      clearTimeout(timeout);
      if (request.current === controller) request.current = null;
      // ALWAYS resolve the checked flag when a check completes — success, error or abort.
      // The old code gated this on `revision === sequence.current`, so a racing
      // visibility/online refresh could leave `checked` permanently false -> infinite loading.
      if (mounted.current) { setRefreshing(false); setChecked(true); }
    }
  }, [api]);

  useEffect(() => {
    mounted.current = true;
    refresh();
    const visible = () => { if (document.visibilityState === 'visible') refresh(); };
    const timer = setInterval(() => { if (document.visibilityState === 'visible') refresh(); }, 30000);
    document.addEventListener('visibilitychange', visible);
    window.addEventListener('online', refresh);
    return () => {
      mounted.current = false;
      clearInterval(timer);
      request.current?.abort();
      request.current = null;
      document.removeEventListener('visibilitychange', visible);
      window.removeEventListener('online', refresh);
    };
  }, [refresh]);

  const update = useCallback(async (enabled, message) => {
    if (updating.current) throw new Error('Pengaturan sedang disimpan.');
    updating.current = true; request.current?.abort();
    const revision = ++sequence.current;
    try {
      const next = await api.update(enabled, message);
      if (mounted.current && revision === sequence.current) { setStatus(next); setChecked(true); setLoaded(true); setError(''); }
      return next;
    } finally {
      updating.current = false;
      if (mounted.current) setRefreshing(false);
    }
  }, [api]);

  return { status, checked, loaded, refreshing, error, refresh, update };
}