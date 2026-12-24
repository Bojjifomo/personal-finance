import { getStoredSession } from './api';

// Sends what happened in the app to today's backlog on the Mac. The server strips
// names and numbers again, so nothing personal depends on this file alone.
interface Entry {
  event: 'buka' | 'layar' | 'lambat' | 'offline' | 'error' | 'promise' | 'crash';
  at: string;
  screen: string;
  count: number;
  message?: string;
  stack?: string;
  path?: string;
  ms?: number;
  bundle?: string;
  device?: string;
}

const KEY = 'saku_activity';
const LIMIT = 50;
let queue: Entry[] = [];
let screen = '';
let timer: number | undefined;
let sending = false;
let onProblem = () => {};

const today = () => new Date().toDateString();

// Events wait here while the Mac is unreachable. They are dropped after the day ends.
function store() {
  try {
    if (queue.length) localStorage.setItem(KEY, JSON.stringify({ day: today(), queue }));
    else localStorage.removeItem(KEY);
  } catch {
    // The queue still works in memory.
  }
}
function restore() {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (saved?.day === today() && Array.isArray(saved.queue)) queue = saved.queue.slice(-LIMIT);
  } catch {
    // Start with an empty queue.
  }
}

export function track(event: Entry['event'], detail: Partial<Entry> = {}) {
  const last = queue[queue.length - 1];
  if (last && last.event === event && last.path === detail.path && last.message === detail.message && last.screen === screen) {
    last.count += 1;
  } else {
    queue.push({ ...detail, event, screen, count: 1, at: new Date().toTimeString().slice(0, 8) });
    queue = queue.slice(-LIMIT);
  }
  store();
  if (['error', 'promise', 'crash'].includes(event)) onProblem();
  timer ??= window.setTimeout(() => {
    timer = undefined;
    void flush();
  }, 1500);
}

export async function flush() {
  if (sending || !queue.length) return;
  sending = true;
  const batch = queue;
  queue = [];
  const token = getStoredSession();
  try {
    const res = await fetch('/api/activity', {
      method: 'POST',
      keepalive: true,
      headers: { 'Content-Type': 'application/json', ...(token ? { 'x-saku-session': token } : {}) },
      body: JSON.stringify({ events: batch }),
    });
    if (!res.ok) throw new Error('not saved');
  } catch {
    queue = [...batch, ...queue].slice(-LIMIT);
  } finally {
    sending = false;
    store();
  }
}

export function trackScreen(name: string) {
  if (name === screen) return;
  screen = name;
  track('layar');
}

/** Called for errors the user should know about. The server already logged its own. */
export function reportProblem() {
  onProblem();
}
export function watchProblems(listener: () => void) {
  onProblem = listener;
  return () => { onProblem = () => {}; };
}

export function startActivity() {
  restore();
  const phone = /iPhone|iPad|Android|Macintosh|Windows/.exec(navigator.userAgent)?.[0] ?? '?';
  const version = /(?:Version|Chrome)\/(\d+)/.exec(navigator.userAgent)?.[1] ?? '?';
  const installed = window.matchMedia('(display-mode: standalone)').matches ? 'app' : 'browser';
  track('buka', {
    bundle: import.meta.url.split('/').pop()?.split('?')[0],
    device: `${phone} v${version} ${installed} ${window.innerWidth}x${window.innerHeight}`,
  });
  window.addEventListener('error', (e) => {
    if (e.message) track('error', { message: e.message, stack: e.error?.stack || `${e.filename}:${e.lineno}:${e.colno}` });
  });
  window.addEventListener('unhandledrejection', (e) => {
    const reason = e.reason as { message?: string; stack?: string } | undefined;
    track('promise', { message: reason?.message || String(e.reason), stack: reason?.stack });
  });
  document.addEventListener('visibilitychange', () => { if (document.hidden) void flush(); });
}
