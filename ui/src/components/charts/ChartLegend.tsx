import { DECISION_COLOR, DECISION_LABEL } from '../../lib/theme';
import { cn } from '../ui/cn';
import { DecisionIcon } from '../ui/DecisionMark';
import type { DecisionKind } from '../../types/terminal';

const ITEMS: DecisionKind[] = ['allow', 'revise', 'deny'];

/** Three verdicts share one visual system everywhere: icon, word, then colour. */
export function DecisionLegend({ className, compact = false, needs = false }: { className?: string; compact?: boolean; needs?: boolean }) {
  return (
    <ul className={cn('flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted', className)} aria-label="Обозначения вердиктов">
      {(needs ? [...ITEMS, 'needs_approval' as const] : ITEMS).map(item => (
        <li key={item} className="inline-flex items-center gap-1.5">
          <span style={{ color: DECISION_COLOR[item] }}>
            <DecisionIcon d={item} size={compact ? 9 : 10} />
          </span>
          <span>{DECISION_LABEL[item]}</span>
        </li>
      ))}
    </ul>
  );
}
