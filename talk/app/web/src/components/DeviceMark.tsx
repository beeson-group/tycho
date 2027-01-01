import { MARKS, type Mark } from '../desktop-labels.ts';
import { Icon } from './ui.tsx';

export function DeviceMark({ mark, onClick }: { mark?: Mark; onClick: () => void }) {
  return (
    <span className="device-mark" data-mark={mark} title={mark && MARKS[mark]} onClick={onClick}>
      {mark && <Icon name="database" label={MARKS[mark]} />}
    </span>
  );
}
