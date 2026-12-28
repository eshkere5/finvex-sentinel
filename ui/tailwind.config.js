/** @type {import('tailwindcss').Config} */
// Token values live in src/styles/tokens.css. This file only maps them into Tailwind.
const rgb = name => `rgb(var(${name}) / <alpha-value>)`;

const steel = {
  DEFAULT: rgb('--steel-400-rgb'),
  200: rgb('--steel-200-rgb'),
  300: rgb('--steel-300-rgb'),
  400: rgb('--steel-400-rgb'),
  500: rgb('--steel-500-rgb'),
  600: rgb('--steel-600-rgb'),
  700: rgb('--steel-700-rgb'),
};
const allow = {
  DEFAULT: rgb('--allow-500-rgb'),
  200: rgb('--allow-200-rgb'),
  300: rgb('--allow-300-rgb'),
  400: rgb('--allow-400-rgb'),
  500: rgb('--allow-500-rgb'),
  600: rgb('--allow-600-rgb'),
};
const revise = {
  DEFAULT: rgb('--revise-500-rgb'),
  200: rgb('--revise-200-rgb'),
  300: rgb('--revise-300-rgb'),
  400: rgb('--revise-400-rgb'),
  500: rgb('--revise-500-rgb'),
  600: rgb('--revise-600-rgb'),
};
const deny = {
  DEFAULT: rgb('--deny-500-rgb'),
  200: rgb('--deny-200-rgb'),
  300: rgb('--deny-300-rgb'),
  400: rgb('--deny-400-rgb'),
  500: rgb('--deny-500-rgb'),
  600: rgb('--deny-600-rgb'),
};

export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    borderRadius: {
      none: '0',
      sm: 'var(--radius-sm)',
      DEFAULT: 'var(--radius-md)',
      md: 'var(--radius-md)',
      lg: 'var(--radius-lg)',
      xl: 'var(--radius-xl)',
      '2xl': 'var(--radius-xl)',
      full: '9999px',
    },
    extend: {
      colors: {
        canvas: rgb('--bg-base-rgb'),
        card: rgb('--bg-card-rgb'),
        raised: rgb('--bg-elevated-rgb'),
        ink: rgb('--text-primary-rgb'),
        muted: rgb('--text-secondary-rgb'),
        faint: rgb('--text-faint-rgb'),
        line: rgb('--border-subtle-rgb'),
        'line-strong': rgb('--border-active-rgb'),
        control: rgb('--border-control-rgb'),
        steel,
        'steel-soft': rgb('--accent-soft-rgb'),
        overlay: 'var(--overlay)',
        allow,
        revise,
        deny,
      },
      borderColor: {
        DEFAULT: rgb('--border-subtle-rgb'),
      },
      fontFamily: {
        display: ['Inter', '"Segoe UI"', 'system-ui', '-apple-system', 'sans-serif'],
        sans: ['Inter', '"Segoe UI"', 'system-ui', '-apple-system', 'Roboto', 'Arial', 'sans-serif'],
        mono: ['Consolas', '"Cascadia Mono"', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace'],
      },
      fontSize: {
        page: ['1.75rem', { lineHeight: '1.2', letterSpacing: '-0.02em' }],
        section: ['1rem', { lineHeight: '1.35', letterSpacing: '-0.005em' }],
        value: ['1.875rem', { lineHeight: '1.1', letterSpacing: '-0.02em' }],
        body: ['0.875rem', { lineHeight: '1.5' }],
        small: ['0.75rem', { lineHeight: '1.4' }],
        label: ['0.75rem', { lineHeight: '1.3' }],
      },
      letterSpacing: {
        display: '-0.02em',
        tight: '-0.01em',
      },
      maxWidth: {
        page: 'var(--page-max)',
      },
      boxShadow: {
        overlay: 'var(--shadow-overlay)',
        drawer: 'var(--shadow-drawer)',
        focus: 'var(--shadow-focus)',
      },
      zIndex: {
        sticky: '20',
        nav: '30',
        drawer: '50',
        tooltip: '60',
        toast: '70',
      },
      transitionTimingFunction: {
        out: 'var(--ease-out)',
        'in-out': 'var(--ease-in-out)',
      },
      transitionDuration: {
        press: '100ms',
        hover: '160ms',
        ui: '220ms',
        data: '320ms',
      },
      opacity: {
        2: '0.02',
        3: '0.03',
        5: '0.05',
        8: '0.08',
        12: '0.12',
        15: '0.15',
      },
    },
  },
  plugins: [],
};
