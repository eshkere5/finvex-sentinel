import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  base: './',                                    // собранный стенд можно положить в любую папку сайта
  plugins: [react()],
  server: { host: '127.0.0.1', port: 5173 },
  preview: { host: '127.0.0.1', port: 4173 },
  build: {
    outDir: 'dist',
    assetsDir: 'assets',
    sourcemap: false,
    rollupOptions: {
      output: {
        // ECharts и zrender лежат в одном общем чанке: страницы не дублируют библиотеку.
        // Обёртка (setup, тема, EChart) отдельно от ленивых компонентов и построителей.
        // Ручной чанк забирает и свои зависимости: без первой строки React уезжает к графикам,
        // и ECharts грузится на каждой странице.
        manualChunks(id: string) {
          if (/node_modules\/react\/|commonjsHelpers|\/src\/lib\/(theme|flow)\.ts$|\/charts\/chartTokens\.ts$/.test(id)) return 'base';
          if (id.includes('/node_modules/echarts/') || id.includes('/node_modules/zrender/')) return 'echarts';
          // Только сама обёртка: готовые графики тянут таблицы и хуки, общие для всех страниц.
          if (/\/charts\/echarts\/(EChart\.tsx|setup\.ts|echartsTheme\.ts)$/.test(id)) return 'echarts-wrapper';
          return undefined;
        },
      },
    },
  },
});
