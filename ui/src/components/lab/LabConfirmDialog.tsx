import type { ReactNode, RefObject } from 'react';

export interface LabConfirmSpec {
  title: string;
  body: ReactNode;
  cost: string;
  confirmLabel: string;
}

export function LabConfirmDialog({
  action,
  spec,
  busy,
  cancelRef,
  onCancel,
  onConfirm,
  costLabel = 'Стоимость',
}: {
  action: string;
  spec: LabConfirmSpec;
  busy: boolean;
  cancelRef: RefObject<HTMLButtonElement>;
  onCancel: () => void;
  onConfirm: () => void;
  costLabel?: string;
}) {
  const titleId = `lab-confirm-${action}-title`;
  const bodyId = `lab-confirm-${action}-body`;
  const costId = `lab-confirm-${action}-cost`;
  return (
    <div role="alertdialog" aria-labelledby={titleId} aria-describedby={`${bodyId} ${costId}`} data-lab-confirm={action} className="rounded-md border border-revise bg-revise/5 p-3">
      <div id={titleId} className="text-sm font-semibold text-ink">{spec.title}</div>
      <p id={bodyId} className="mt-1 text-[13px] text-muted">{spec.body}</p>
      <p id={costId} className="mt-1 text-xs text-muted">
        <span className="text-faint">{costLabel} </span>
        {spec.cost}
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <button ref={cancelRef} type="button" data-lab-confirm-action="cancel" className="fx-btn" onClick={onCancel} disabled={busy}>
          Отмена
        </button>
        <button
          type="button"
          data-lab-confirm-action="confirm"
          onClick={onConfirm}
          disabled={busy}
          className="min-h-[32px] rounded-sm border border-revise bg-revise px-3 text-[13px] font-semibold text-canvas disabled:opacity-50"
        >
          {busy ? 'Выполняю…' : spec.confirmLabel}
        </button>
      </div>
    </div>
  );
}
