import type { ReactNode, SVGProps } from 'react';

export type IconName =
  | 'terminal'
  | 'journal'
  | 'agents'
  | 'lab'
  | 'chat'
  | 'mandate'
  | 'analytics'
  | 'rules'
  | 'modules'
  | 'settings'
  | 'check'
  | 'alert'
  | 'x'
  | 'circle'
  | 'dot'
  | 'arrow-up'
  | 'arrow-down'
  | 'arrow-right'
  | 'refresh'
  | 'chevron-down'
  | 'external'
  | 'copy'
  | 'info'
  | 'lock'
  | 'search'
  | 'play'
  | 'pause'
  | 'stop'
  | 'shield'
  | 'database'
  | 'activity'
  | 'flow'
  | 'clock'
  | 'menu'
  | 'close'
  | 'plus'
  | 'minus'
  | 'more'
  | 'key'
  | 'filter'
  | 'download'
  | 'upload'
  | 'eye'
  | 'code'
  | 'link'
  | 'wallet';

const paths: Record<IconName, ReactNode> = {
  terminal: (
    <>
      <rect x="2" y="3.5" width="12" height="9" rx="1" />
      <path d="M4.5 6.5l2 2-2 2M8 10.5h3.5" />
    </>
  ),
  wallet: (
    <>
      <path d="M12.5 5V3.5h-9a1.5 1.5 0 0 0 0 3H13.5V13h-10A1.5 1.5 0 0 1 2 11.5V5" />
      <path d="M10.8 9.7h.4" />
    </>
  ),
  journal: (
    <>
      <path d="M4 2.5h6.5L14 5.5v8H4z" />
      <path d="M10.5 2.5v3h3M6.5 8h5M6.5 10.5h3.5" />
    </>
  ),
  agents: (
    <>
      <circle cx="5.5" cy="5.5" r="2" />
      <path d="M2 13.5c0-2.1 1.6-3.5 3.5-3.5s3.5 1.4 3.5 3.5" />
      <circle cx="11.5" cy="4.5" r="1.5" />
      <path d="M9 12.5c.2-1.7 1.2-2.6 2.5-2.6 1.7 0 2.5 1.2 2.5 3" />
    </>
  ),
  lab: (
    <>
      <path d="M6 2.5v4L3 12.5v1h10v-1L10 6.5v-4M4.5 10.5h7" />
    </>
  ),
  chat: (
    <>
      <path d="M3 3h10v7H8l-3 2.5V10H3z" />
      <path d="M5.5 6h5M5.5 8h3.5" />
    </>
  ),
  mandate: (
    <>
      <path d="M4 2.5h6.5L13 5v8.5H4z" />
      <path d="M10.5 2.5v3h3M6.5 8h4M6.5 10.5h2.5" />
      <path d="M11.5 11.5l1 1 2-2.2" />
    </>
  ),
  analytics: (
    <>
      <path d="M2.5 13.5h11M4.5 11V8M7.5 11V4.5M10.5 11V6.5M13.5 11V9" />
    </>
  ),
  rules: (
    <>
      <path d="M3 4h10M3 8h10M3 12h6" />
      <path d="M12 11l1.2 1.2L15 10" />
    </>
  ),
  modules: (
    <>
      <rect x="2.5" y="2.5" width="4" height="4" />
      <rect x="9.5" y="2.5" width="4" height="4" />
      <rect x="2.5" y="9.5" width="4" height="4" />
      <rect x="9.5" y="9.5" width="4" height="4" />
    </>
  ),
  settings: (
    <>
      <path d="M2 5h12M2 11h12" />
      <circle cx="6" cy="5" r="1.5" />
      <circle cx="10" cy="11" r="1.5" />
    </>
  ),
  check: <path d="M3 8.5l3.2 3.2L13 4.8" />,
  alert: (
    <>
      <path d="M8 2.5l6 11H2z" />
      <path d="M8 6v3.5M8 11.8v.2" />
    </>
  ),
  x: <path d="M4 4l8 8M12 4l-8 8" />,
  circle: <circle cx="8" cy="8" r="4.5" />,
  dot: <circle cx="8" cy="8" r="2.5" fill="currentColor" stroke="none" />,
  'arrow-up': <path d="M8 13V3M4.5 6.5L8 3l3.5 3.5" />,
  'arrow-down': <path d="M8 3v10M4.5 9.5L8 13l3.5-3.5" />,
  'arrow-right': <path d="M3 8h10M9.5 4.5L13 8l-3.5 3.5" />,
  refresh: (
    <>
      <path d="M13 6.5A5.5 5.5 0 103 8" />
      <path d="M13 3v3.5H9.5" />
    </>
  ),
  'chevron-down': <path d="M4 6l4 4 4-4" />,
  external: (
    <>
      <path d="M9 3h4v4M13 3L7.5 8.5" />
      <path d="M12 9.5v3H3.5v-8H7" />
    </>
  ),
  copy: (
    <>
      <rect x="5.5" y="5.5" width="8" height="8" />
      <path d="M10.5 5.5v-3h-8v8h3" />
    </>
  ),
  info: (
    <>
      <circle cx="8" cy="8" r="5.5" />
      <path d="M8 7.2v4M8 4.8v.2" />
    </>
  ),
  lock: (
    <>
      <rect x="3.5" y="7" width="9" height="6.5" />
      <path d="M5.5 7V5a2.5 2.5 0 015 0v2" />
    </>
  ),
  search: (
    <>
      <circle cx="7" cy="7" r="4.5" />
      <path d="M10.5 10.5L14 14" />
    </>
  ),
  play: <path d="M5 3l8 5-8 5z" />,
  pause: <path d="M5 3v10M11 3v10" />,
  stop: <rect x="4" y="4" width="8" height="8" />,
  shield: (
    <>
      <path d="M8 2l5 2v4c0 3-2.2 5.2-5 6-2.8-.8-5-3-5-6V4l5-2z" />
      <path d="M5.8 8l1.5 1.5 3-3" />
    </>
  ),
  database: (
    <>
      <ellipse cx="8" cy="4" rx="5.5" ry="2" />
      <path d="M2.5 4v8c0 1.1 2.5 2 5.5 2s5.5-.9 5.5-2V4M2.5 8c0 1.1 2.5 2 5.5 2s5.5-.9 5.5-2" />
    </>
  ),
  activity: <path d="M1.5 8h3l2-5 3 10 2-5h3" />,
  flow: <><circle cx="6.2" cy="9" r="4.2" /><circle cx="12.6" cy="4" r="1.7" /><circle cx="13.2" cy="11.4" r="1" /></>,
  clock: (
    <>
      <circle cx="8" cy="8" r="5.5" />
      <path d="M8 4.5V8l2.5 1.5" />
    </>
  ),
  menu: <path d="M2.5 4h11M2.5 8h11M2.5 12h11" />,
  close: <path d="M4 4l8 8M12 4l-8 8" />,
  plus: <path d="M8 3v10M3 8h10" />,
  minus: <path d="M3 8h10" />,
  more: (
    <>
      <circle cx="3" cy="8" r="1" fill="currentColor" stroke="none" />
      <circle cx="8" cy="8" r="1" fill="currentColor" stroke="none" />
      <circle cx="13" cy="8" r="1" fill="currentColor" stroke="none" />
    </>
  ),
  key: (
    <>
      <circle cx="5" cy="8" r="2.5" />
      <path d="M7.5 8H14M12 8v2.5M10 8v2" />
    </>
  ),
  filter: <path d="M2.5 4h11L9.5 9v4l-3-1V9z" />,
  download: (
    <>
      <path d="M8 2.5v8M4.5 7L8 10.5 11.5 7M3 13.5h10" />
    </>
  ),
  upload: (
    <>
      <path d="M8 10.5v-8M4.5 6L8 2.5 11.5 6M3 13.5h10" />
    </>
  ),
  eye: (
    <>
      <path d="M1.5 8s2.5-4 6.5-4 6.5 4 6.5 4-2.5 4-6.5 4S1.5 8 1.5 8z" />
      <circle cx="8" cy="8" r="1.8" />
    </>
  ),
  code: <path d="M5.5 4L2 8l3.5 4M10.5 4L14 8l-3.5 4" />,
  link: (
    <>
      <path d="M6.5 9.5l3-3" />
      <path d="M5 6.5l1.5-1.5a2.5 2.5 0 013.5 0l.5.5M11 9.5L9.5 11a2.5 2.5 0 01-3.5 0L5.5 10.5" />
    </>
  ),
};

export interface IconProps extends Omit<SVGProps<SVGSVGElement>, 'name'> {
  name: IconName;
  size?: number;
}

export function Icon({ name, size = 16, className, ...rest }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="square"
      strokeLinejoin="miter"
      aria-hidden
      className={className}
      {...rest}
    >
      {paths[name]}
    </svg>
  );
}
