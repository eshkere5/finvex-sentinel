import type { ChatResp } from '../types/gateway';
import type { Answers, Json } from './records';

const number = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });
const REGIME: Record<string, string> = { BULL_TREND: 'рост', BEAR_TREND: 'снижение', RANGE: 'боковое движение', CRASH: 'обвал', RALLY_FRENZY: 'резкий рост' };

/** Ответы собраны из записи. Языковая модель в стенде не вызывается. */
export function chat(text: string, db: Answers): ChatResp {
  const say = (answer: string, tool?: string): ChatResp => ({
    answer, images: [], via: 'analyst', note: 'Заготовленный ответ стенда, модель не вызывалась', tools: tool ? [{ name: tool, ok: true }] : [],
  });
  const assets = db['/api/assets'].items as Json[];
  const asset = assets.find(a => text.toUpperCase().includes(a.symbol)) ?? assets.find(a => text.toLowerCase().includes(String(a.name).toLowerCase().slice(0, 5)));
  if (asset && !/песочниц|прогон/i.test(text)) {
    const m = db[`/api/market-context?symbol=${asset.symbol}`];
    return say([
      `${asset.symbol}: ${number.format(m.price)} ${m.currency}, за день ${number.format(m.change_1d_pct)} %.`,
      `RSI ${number.format(m.rsi14)}, дневная волатильность ${number.format(m.volatility_20d_pct)} %, от максимума за 60 дней ${number.format(m.drawdown_60d_pct)} %.`,
      REGIME[m.regime] ? `Состояние рынка: ${REGIME[m.regime]}.` : '',
      'Цены учебные.',
    ].filter(Boolean).join(' '), 'finvex_verify');
  }
  if (/состояни|модул|агент|вердикт|решени/i.test(text)) {
    const { stats } = db['/api/state'];
    const modules = db['/api/modules'].items as Json[];
    return say(`Включено модулей: ${modules.filter(m => m.enabled).length} из ${modules.length}. Агентов: ${db['/api/agents'].items.length}. `
      + `Решений за сутки: ${stats.total}, из них разрешено ${stats.allow}, на доработку ${stats.revise}, отказов ${stats.deny}, на согласование ${stats.needs_approval}. `
      + `В журнале ${db['/api/ledger'].count} записей, цепочка цела.`, 'finvex_snapshot');
  }
  return say(`В стенде модель не подключена, поэтому отвечаю только по записи: могу разобрать ${assets.map(a => a.symbol).join(', ')} или показать состояние системы. В полном Finvex здесь отвечает модель, которую подключили вы.`);
}
