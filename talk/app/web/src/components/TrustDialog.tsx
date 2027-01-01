import { useState } from 'react';
import { api } from '../api.ts';
import { TRUST_LABELS } from '../desktop-labels.ts';
import { Dialog, failure } from './ui.tsx';

type Props = { projectId: string; folder: string; onError: (text: string) => void; onClose: () => void };

export function TrustDialog({ projectId, folder, onError, onClose }: Props) {
  const [busy, setBusy] = useState(false);
  const trust = () => {
    setBusy(true);
    onError('');
    api
      .trustFolder(projectId)
      .catch((err) => onError(failure(err, 'the folder could not be trusted')))
      .finally(onClose);
  };
  return (
    <Dialog title={TRUST_LABELS.title} onClose={onClose}>
      <p className="muted path">{folder}</p>
      <div className="end">
        <button type="button" className="btn" onClick={onClose}>
          {TRUST_LABELS.cancel}
        </button>
        <button type="button" className="btn primary" disabled={busy} onClick={trust}>
          {TRUST_LABELS.trust}
        </button>
      </div>
    </Dialog>
  );
}
