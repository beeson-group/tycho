import { api, type Project, type User } from '../api.ts';
import { desktop } from '../desktop.ts';
import { RepositoryDialog } from './RepositoryDialog.tsx';

const nameFor = (title: string): string => {
  const words = title.normalize('NFKD').replace(/[^\w\s.-]/g, '').trim().replace(/[\s_]+/g, '-').toLowerCase();
  return (/^talk(-|$)/.test(words) ? words : `talk-${words}`).slice(0, 80).replace(/-+$/, '');
};

type Props = {
  user: User;
  project: Project;
  onConnected: () => Promise<void>;
  onError: (text: string) => void;
  onClose: () => void;
};

export function ConnectDialog({ user, project, onConnected, onError, onClose }: Props) {
  const connect = async (repo: string) => {
    await api.gitLink(project.id, { repo });
    await onConnected();
    return true;
  };
  return (
    <RepositoryDialog
      title="Connect to GitHub"
      user={desktop ? null : user}
      list={(query) => api.gitRepositories(project.id, query)}
      newName={nameFor(project.title)}
      action="Connect"
      run={connect}
      failed="the talk could not be connected"
      onError={onError}
      onClose={onClose}
    />
  );
}
