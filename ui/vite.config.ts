import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/** Preview отдаёт собранный index.html, поэтому подставляет токен из окружения так же, как это делает Python-сервер. */
function previewToken(token: string): Plugin {
  return {
    name: 'finvex-preview-token',
    configurePreviewServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url !== '/' && req.url !== '/index.html') return next();
        const html = readFileSync(resolve('dist/index.html'), 'utf8').replace('__TOKEN__', token);
        res.statusCode = 200;
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end(html);
      });
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '.', '');
  const target = env.FINVEX_URL || 'http://127.0.0.1:8765';
  const token = env.VITE_FINVEX_TOKEN || '';
  const proxy = { '/api': target, '/gateway': target };
  return {
    plugins: [react(), previewToken(token)],
    server: { host: '127.0.0.1', port: 5173, proxy },          // dev: только loopback
    preview: { host: '127.0.0.1', port: 4173, proxy },        // preview собранного dist тоже должен видеть API, а не отдавать 404
    build: {
      outDir: 'dist',
      assetsDir: 'assets',
      sourcemap: false,
      rollupOptions: {
        output: {
          // ECharts и zrender — один общий чанк: страницы не дублируют библиотеку.
          // Обёртка (setup/тема/EChart) отдельно от ленивых компонентов и построителей.
          manualChunks(id: string) {
            if (id.includes('/node_modules/echarts/') || id.includes('/node_modules/zrender/')) return 'echarts';
            if (id.includes('/src/components/charts/echarts/')) {
              if (id.includes('/builders/') || /(AgentBalanceEChart|VerdictTimelineEChart|BalanceEChart)\.tsx$/.test(id)) return undefined;
              return 'echarts-wrapper';
            }
            return undefined;
          },
        },
      },
    },
  };
});
