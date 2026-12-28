export type Density = 'compact' | 'comfortable' | 'terminal';

const KEY = 'finvex-density';

export function readDensity(): Density {
  try {
    const value = window.localStorage.getItem(KEY);
    return value === 'compact' || value === 'terminal' ? value : 'comfortable';
  } catch {
    return 'comfortable';
  }
}

export function applyDensity(density: Density): void {
  document.documentElement.dataset.density = density;
}

export function saveDensity(density: Density): void {
  try { window.localStorage.setItem(KEY, density); } catch { /* localStorage может быть недоступен */ }
  applyDensity(density);
}
