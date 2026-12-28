import { useEffect, useState } from 'react';
import { useModuleRegistry, useModuleToggle } from '../core/moduleRegistry';
import ChatTab from '../components/lab/ChatTab';
import { AgentNav } from '../components/agents/AgentNav';
import { ConnectAgent } from '../components/agents/ConnectAgent';
import { publicMarket } from '../lib/marketVenues';

function ModuleOff({ moduleId }: { moduleId: string }) {
  const title = useModuleRegistry(s => s.manifests[moduleId]?.title ?? moduleId);
  const { blockedReason, toggle } = useModuleToggle(moduleId);
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <section className="fx-note">
      <p className="text-sm text-muted">Модуль «{title}» выключен, поэтому чат недоступен.</p>
      <button type="button" disabled={blockedReason !== null} title={blockedReason ?? undefined}
        onClick={() => { void toggle().then(r => { if (!r.ok) setMsg(r.reason ?? 'Не удалось включить'); }); }}
        className="fx-btn mt-3">Включить модуль</button>
      {blockedReason || msg ? <p className="mt-2 text-xs text-revise">{msg ?? blockedReason}</p> : null}
    </section>
  );
}

const connecting = () => location.hash.startsWith('#lab/connect');

export default function LabPage() {
  const hubOn = useModuleRegistry(s => s.enabled['agent-hub']);
  const [connect, setConnect] = useState(connecting);
  useEffect(() => {
    const follow = () => setConnect(connecting());
    window.addEventListener('hashchange', follow);
    return () => window.removeEventListener('hashchange', follow);
  }, []);
  return (
    <div className="fx-stack">
      <AgentNav current={connect ? '#lab/connect' : '#lab'} />
      {connect ? <ConnectAgent />
        : publicMarket ? <p className="fx-note max-w-[760px] text-sm text-muted">Для чата нужен ключ языковой модели.</p>
        : hubOn ? <ChatTab /> : <ModuleOff moduleId="agent-hub" />}
    </div>
  );
}
