/** Предохранитель останавливает вызовы агента после сбоев подряд. */
export const breakerText = (state?: string): string =>
  state === 'open' ? 'сработал' : state === 'half_open' || state === 'half-open' ? 'проверяет связь' : 'в норме';
