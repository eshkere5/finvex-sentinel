/**
 * Регистрация модулей ECharts по волнам.
 *
 * Пилот: только линия, столбцы, сетка, подсказка, зум и доступность.
 * Sankey, heatmap, gauge, funnel, custom, visualMap и markLine/markArea
 * подключаются в волнах 2–3, когда появятся соответствующие графики, —
 * иначе чанк тянет код, который не используется.
 */
import * as echarts from 'echarts/core';
import { BarChart, LineChart, ScatterChart } from 'echarts/charts';
import { AriaComponent, DataZoomComponent, GridComponent, TooltipComponent } from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';

import { FINVEX_THEME, FINVEX_THEME_OPTIONS } from './echartsTheme';

echarts.use([LineChart, BarChart, ScatterChart, GridComponent, TooltipComponent, DataZoomComponent, AriaComponent, SVGRenderer]);
echarts.registerTheme(FINVEX_THEME, FINVEX_THEME_OPTIONS);

export { echarts };
