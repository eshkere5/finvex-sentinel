import { useState } from 'react';
import { useModuleRegistry, useModuleToggle } from '../core/moduleRegistry';
import ChatTab from '../components/lab/ChatTab';

function ModuleOff({ moduleId }: { moduleId: string }) {
  const title = useModuleRegistry(s => s.manifests[moduleId]?.title ?? moduleId);
  const { blockedReason, toggle } = useModuleToggle(moduleId);
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <section className="border border-dashed border-line-strong p-6">
      <p className="text-sm text-muted">Модуль «{title}» выключен, поэтому аналитик недоступен.</p>
      <button type="button" disabled={blockedReason !== null} title={blockedReason ?? undefined}
        onClick={() => { void toggle().then(r => { if (!r.ok) setMsg(r.reason ?? 'Не удалось включить'); }); }}
        className="fx-btn mt-3">Включить модуль</button>
      {blockedReason || msg ? <p className="mt-2 text-xs text-revise">{msg ?? blockedReason}</p> : null}
    </section>
  );
}

export default function LabPage() {
  const hubOn = useModuleRegistry(s => s.enabled['agent-hub']);
  return hubOn ? <ChatTab /> : <ModuleOff moduleId="agent-hub" />;
}
