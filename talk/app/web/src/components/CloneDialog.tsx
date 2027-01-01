import { useEffect, useRef } from 'react';
import { api } from '../api.ts';
import { openTalk, type Desktop } from '../desktop.ts';
import { LABELS } from '../desktop-labels.ts';
import { RepositoryDialog } from './RepositoryDialog.tsx';

type Props = { desktop: Desktop; onError: (text: string) => void; onClose: () => void };

export function CloneDialog({ desktop, onError, onClose }: Props) {
  const stop = useRef<AbortController>(null);
  useEffect(() => () => stop.current?.abort(), []);
  const clone = async (repo: string) => {
    const { signal } = (stop.current = new AbortController());
    const folder = await desktop.chooseFolder((await api.deviceSettings()).location);
    if (!folder || signal.aborted) return false;
    try {
      const { id } = await api.cloneRepository(repo, folder, signal);
      openTalk(desktop, id);
      return true;
    } catch (err) {
      if (signal.aborted) return false;
      throw err;
    }
  };
  return (
    <RepositoryDialog
      title={LABELS.cloneWindow}
      user={null}
      list={api.deviceRepositories}
      action={LABELS.clone}
      run={clone}
      failed="The folder could not be opened"
      stoppable
      onError={onError}
      onClose={onClose}
    />
  );
}
