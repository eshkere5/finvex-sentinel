import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { applyDensity, readDensity } from './lib/density';
import { Guide } from './stand/Guide';
import { startStand } from './stand/start';
import './styles/tokens.css';
import './index.css';
import './styles/workspace.css';

applyDensity(readDensity());

const root = document.getElementById('root')!;

startStand().then(
  () => createRoot(root).render(<StrictMode><App /><Guide /></StrictMode>),
  () => { root.textContent = 'Запись стенда не загрузилась. Запустите его через npm run dev или npm run preview: из файла страница не работает.'; },
);
