/** Тема ECharts из существующих токенов: палитра, оси, сетка, моно-шрифт подписей. */
import { THEME, FONT_SANS } from '../../../lib/theme';
import { CHART } from '../chartTokens';

export const FINVEX_THEME = 'finvex';

const axisLabel = { color: CHART.axis, fontFamily: CHART.font, fontSize: 11 };
const splitLine = { show: true, lineStyle: { color: CHART.gridFaint, type: [2, 4] as [number, number] } };
const axisLine = { lineStyle: { color: CHART.baseline } };

export const FINVEX_THEME_OPTIONS = {
  backgroundColor: 'transparent',
  color: [THEME.allow, THEME.revise, THEME.deny, THEME.accent, THEME.ink2],
  textStyle: { fontFamily: FONT_SANS, color: CHART.axis, fontSize: 12 },
  categoryAxis: { axisLine, axisTick: { show: false }, axisLabel, splitLine: { show: false } },
  timeAxis: { axisLine, axisTick: { show: false }, axisLabel, splitLine: { show: false } },
  valueAxis: { axisLine: { show: false }, axisTick: { show: false }, axisLabel, splitLine },
  line: { symbol: 'circle', symbolSize: 5, lineStyle: { width: 2 } },
  bar: { barMaxWidth: 22 },
  tooltip: {
    backgroundColor: THEME.s1,
    borderColor: CHART.grid,
    borderWidth: 1,
    padding: [8, 10],
    transitionDuration: 0,
    textStyle: { color: THEME.ink, fontFamily: FONT_SANS, fontSize: 12 },
    extraCssText: 'box-shadow:none;border-radius:4px;',
  },
  grid: { top: 28, left: 44, right: 20, bottom: 28 },
};
