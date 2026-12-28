import { loadBase } from './records';
import { startServer } from './server';
import { startStream } from './stream';

/** Запись загружается до первого рендера, поэтому интерфейс работает так же, как с настоящим сервером. */
export async function startStand() {
  const answers = await loadBase();
  startServer(answers);
  startStream(answers);
}
