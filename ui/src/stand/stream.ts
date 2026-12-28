import type { Answers, Json } from './records';

type Listener = (event: MessageEvent<string>) => void;

const open = new Set<StandStream>();
let answers: Answers = {};
let lastId = 0;

export const nextId = () => ++lastId;

/** Событие всем открытым страницам, как это делает сервер. */
export function emit(name: string, data: Json, extra: Json = {}) {
  const envelope = { id: nextId(), ts: Date.now() / 1000, data, ...extra };
  for (const stream of open) stream.push(name, envelope);
  return envelope;
}

/** Замена потока событий сервера: цена слегка колеблется вокруг записанной, остальное приходит от действий. */
export class StandStream {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  readyState = 0;
  onopen: ((event: Event) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  private listeners = new Map<string, Listener[]>();
  private timer = 0;
  private drift = 0;

  constructor(url: string) {
    const symbol = new URL(url, location.href).searchParams.get('symbol') ?? '';
    window.setTimeout(() => {
      if (this.readyState === StandStream.CLOSED) return;
      this.readyState = StandStream.OPEN;
      open.add(this);
      this.onopen?.(new Event('open'));
      this.tick(symbol);
      this.timer = window.setInterval(() => this.tick(symbol), 2500);
    }, 0);
  }

  addEventListener(name: string, listener: Listener) {
    this.listeners.set(name, [...(this.listeners.get(name) ?? []), listener]);
  }

  push(name: string, body: Json) {
    const event = new MessageEvent<string>(name, { data: JSON.stringify(body) });
    for (const listener of this.listeners.get(name) ?? []) listener(event);
  }

  close() {
    this.readyState = StandStream.CLOSED;
    open.delete(this);
    window.clearInterval(this.timer);
  }

  private tick(symbol: string) {
    const snap = answers[`/api/terminal?symbol=${symbol}`];
    if (!snap || document.hidden) return;
    this.drift = this.drift * 0.8 + (Math.random() - 0.5) * 0.0004;
    const base = snap.tick.price as number;
    const digits = base > 50 ? 2 : 4;
    const modules = answers['/api/modules'].items as Json[];
    this.push('tick', {
      ts: Date.now() / 1000,
      tick: { ...snap.tick, price: Number((base * (1 + this.drift)).toFixed(digits)) },
      activity: {},
      enabled: Object.fromEntries(modules.map(m => [m.id, m.enabled])),
    });
  }
}

export function startStream(from: Answers) {
  answers = from;
  lastId = Math.max(...Object.entries(from).filter(([k]) => k.startsWith('/api/terminal')).map(([, v]) => v.last_id as number));
  window.EventSource = StandStream as unknown as typeof EventSource;
}
