import { Component, type ReactNode } from 'react';
import { Button } from './Button';
import { ErrorState } from './StateBlock';

/** Сбой раздела не должен гасить меню и остальные разделы. Перезагрузка нужна и после обновления сборки: старые файлы уже удалены. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() { return { failed: true }; }

  render() {
    return this.state.failed
      ? <ErrorState title="Раздел не открылся" action={<Button onClick={() => window.location.reload()}>Обновить страницу</Button>} />
      : this.props.children;
  }
}
