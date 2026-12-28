/** Суммы на экранах: до тысячи с копейками, дальше целые. */
const whole = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 });
const SIGN: Record<string, string> = { RUB: '₽', USD: '$' };

export const exact = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });
const cents = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const percent = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2, signDisplay: 'exceptZero' });

/** Меньше половины копейки: это погрешность счёта, а не результат. */
const near = (v: number) => (Math.abs(v) < 0.005 ? 0 : v);

export const money = (v: number, currency = '') => `${(Math.abs(v) >= 1000 ? whole : near(v) ? cents : whole).format(near(v))} ${SIGN[currency] ?? currency}`.trim();
export const signed = (v: number, currency = '') => `${near(v) > 0 ? '+' : ''}${money(v, currency)}`;
export const tone = (v: number) => (near(v) > 0 ? 'text-allow' : near(v) < 0 ? 'text-deny' : 'text-muted');
