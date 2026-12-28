/** Форматирование для графиков: MSK, ru-RU, безопасный HTML подсказок. */

export const MSK_TZ = 'Europe/Moscow';

const timeFmt = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit', timeZone: MSK_TZ });
const dateTimeFmt = new Intl.DateTimeFormat('ru-RU', {
  day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: MSK_TZ,
});

const dateFmt = new Intl.DateTimeFormat('ru-RU', { day: '2-digit', month: '2-digit', timeZone: MSK_TZ });

export const fmtMskDate = (ms: number): string => dateFmt.format(new Date(ms));
export const fmtMskTime = (ms: number): string => timeFmt.format(new Date(ms));
export const fmtMskDateTime = (ms: number): string => dateTimeFmt.format(new Date(ms));
export const fmtInt = (n: number): string => new Intl.NumberFormat('ru-RU').format(n);

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
