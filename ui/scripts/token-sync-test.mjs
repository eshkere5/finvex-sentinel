import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../src/styles/tokens.css', import.meta.url), 'utf8');
const theme = readFileSync(new URL('../src/lib/theme.ts', import.meta.url), 'utf8');

const cssVars = new Map();
for (const match of css.matchAll(/--([a-z0-9-]+):\s*([^;]+);/gi)) cssVars.set(match[1], match[2].trim());

const rgbHex = value => {
  const hex = value.match(/^#([0-9a-f]{6})$/i);
  if (hex) return `#${hex[1].toUpperCase()}`;
  const rgb = value.match(/^(\d{1,3})\s+(\d{1,3})\s+(\d{1,3})$/);
  if (!rgb) return null;
  return `#${[rgb[1], rgb[2], rgb[3]].map(n => Number(n).toString(16).padStart(2, '0')).join('').toUpperCase()}`;
};

const cssColor = name => {
  const value = cssVars.get(name);
  return value ? rgbHex(value) : null;
};

const parseObject = (name, source) => {
  const block = source.match(new RegExp(`export const ${name} = \\{([\\s\\S]*?)\\} as const;`))?.[1] ?? '';
  const out = new Map();
  for (const match of block.matchAll(/([a-zA-Z0-9]+):\s*'(#[0-9a-fA-F]{6})'/g)) out.set(match[1], match[2].toUpperCase());
  return out;
};

const themeMap = parseObject('THEME', theme);
const textMap = parseObject('DECISION_TEXT_COLOR', theme);
assert.ok(themeMap.size >= 10, 'could not read THEME from lib/theme.ts');

const aliases = {
  bg: 'bg-base-rgb', s1: 'bg-card-rgb', s2: 'bg-elevated-rgb', s3: 'accent-soft-rgb',
  line: 'border-subtle-rgb', lineStrong: 'border-active-rgb',
  ink: 'text-primary-rgb', ink2: 'text-secondary-rgb', ink3: 'chart-ink-3-rgb', ink4: 'chart-ink-4-rgb',
  accent: 'accent-steel-rgb', allow: 'verdict-allow', revise: 'verdict-revise', deny: 'verdict-deny',
  priceUp: 'price-up', priceDown: 'price-down', priceLine: 'price-line',
  averageFast: 'average-fast', averageSlow: 'average-slow',
};
const errors = [];
for (const [key, cssName] of Object.entries(aliases)) {
  const expected = cssColor(cssName);
  const actual = themeMap.get(key);
  if (!expected) errors.push(`tokens.css: --${cssName} is missing or not a colour`);
  else if (actual !== expected) errors.push(`THEME.${key}: ${actual ?? 'missing'} != --${cssName} ${expected}`);
}
for (const [key, cssName] of Object.entries({ allow: 'verdict-allow-text', revise: 'verdict-revise-text', deny: 'verdict-deny-text' })) {
  const expected = cssColor(cssName);
  const actual = textMap.get(key);
  if (actual !== expected) errors.push(`DECISION_TEXT_COLOR.${key}: ${actual ?? 'missing'} != --${cssName} ${expected}`);
}
assert.deepEqual(errors, [], `token drift\n${errors.join('\n')}`);
console.log(`Token sync: ${themeMap.size} THEME colours and ${textMap.size} verdict text colours match tokens.css — ok`);
