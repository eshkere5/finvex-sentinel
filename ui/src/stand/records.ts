import baseUrl from './data/base.json?url';
import chartsUrl from './data/charts.json?url';
import reviewsUrl from './data/reviews.json?url';

// Ответы сервера записаны заранее. Их форма описана в src/types, здесь она не повторяется.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Json = any;
export type Answers = Record<string, Json>;

export const SOURCE = 'учебные данные';

const realFetch = window.fetch.bind(window);
const RealDate = Date;

async function read(url: string): Promise<Json> {
  const res = await realFetch(url);
  if (!res.ok) throw new Error(`Запись стенда не загружена: ${res.status}`);
  return res.json();
}

/** Часы стенда начинаются с момента записи: иначе через день все сроки и цены в ней устареют. */
function setClock(at: string) {
  const shift = RealDate.parse(at) - RealDate.now();
  const now = () => RealDate.now() + shift;
  window.Date = new Proxy(RealDate, {
    construct: (target, args) => (args.length ? Reflect.construct(target, args) : new target(now())),
    get: (target, key) => (key === 'now' ? now : Reflect.get(target, key)),
  });
}

export async function loadBase(): Promise<Answers> {
  const { at, answers } = await read(baseUrl) as { at: string; answers: Answers };
  setClock(at);
  // Чат отвечает заготовками, поэтому поле ввода должно быть доступно без ключа модели.
  for (const path of ['/api/state', '/api/news/status']) Object.assign(answers[path].llm, { has_key: true, model: 'учебная-модель' });
  for (const [path, body] of Object.entries(answers)) {
    if (path.startsWith('/api/forecast/zone')) body.source = SOURCE;
    if (path.startsWith('/api/terminal')) body.tick.demo = true;
  }
  return answers;
}

function once(load: () => Promise<Answers>) {
  let made: Promise<Answers> | null = null;
  return () => {
    made ??= load().catch(e => { made = null; throw e; });
    return made;
  };
}

export const charts = once(async () => {
  const all = await read(chartsUrl) as Answers;
  for (const asset of Object.values(all)) asset.source = SOURCE;
  return all;
});

export const reviews = once(() => read(reviewsUrl));
