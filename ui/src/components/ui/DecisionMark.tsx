import { DECISION_TEXT_COLOR, DECISION_LABEL } from '../../lib/theme';
import type { DecisionKind } from '../../types/terminal';

const CHECKS: Record<'ok' | 'bad', string> = {
  ok: 'M3 8.5l3.2 3.2L13 4.8',
  bad: 'M4 4l8 8M12 4l-8 8',
};

/**
 * Verdict marks: allow is a triangle, revise a circle, deny a cross.
 * The same geometry is used in legends, badges and chart tooltips.
 */
export function DecisionIcon({ d, size = 11 }: { d: DecisionKind; size?: number }) {
  if (d === 'deny') {
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden className="shrink-0">
        <path d="M4 4l8 8M12 4l-8 8" />
      </svg>
    );
  }
  if (d === 'revise') {
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden className="shrink-0">
        <circle cx="8" cy="8" r="4.2" fill="currentColor" />
      </svg>
    );
  }
  if (d === 'needs_approval') {
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" aria-hidden className="shrink-0">
        <path d="M8 2.7 13.3 8 8 13.3 2.7 8Z" />
      </svg>
    );
  }
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden className="shrink-0">
      <path d="M8 2.8 14.2 13H1.8Z" fill="currentColor" />
    </svg>
  );
}

/** Verdict word + the same small mark. */
export function DecisionBadge({ d, short = false }: { d: DecisionKind; short?: boolean }) {
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap font-medium" style={{ color: DECISION_TEXT_COLOR[d] }}>
      <DecisionIcon d={d} size={11} />
      {short ? <span className="sr-only">{DECISION_LABEL[d]}</span> : DECISION_LABEL[d]}
    </span>
  );
}

export function CheckIcon({ ok, size = 13 }: { ok: boolean; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden className="shrink-0">
      <path d={ok ? CHECKS.ok : CHECKS.bad} />
    </svg>
  );
}
