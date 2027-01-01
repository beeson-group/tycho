import { useEffect, useState } from 'react';
import { api, type ExportJob } from '../api.ts';
import { chooseExport, type Desktop } from '../desktop.ts';
import { WITHOUT_RECORDINGS } from '../desktop-labels.ts';
import { ExportRow } from './ExportRow.tsx';
import { failure, useLatest } from './ui.tsx';

const STARTED = 'tycho-talk-exports';
const POLL_MS = 1500;

const started = (): string[] => JSON.parse(sessionStorage.getItem(STARTED) ?? '[]') as string[];
const keep = (ids: string[]) => sessionStorage.setItem(STARTED, JSON.stringify(ids));
const pending = ({ status }: ExportJob) => status === 'queued' || status === 'running';

type Places = [ExportJob | null, ExportJob | null];
const NONE: Places = [null, null];
const placed = (before: Places, jobs: ExportJob[]): Places => {
  const now = before.map((kept) => jobs.find((job) => job.id === kept?.id) ?? null) as Places;
  const rest = jobs.filter((job) => !now.includes(job));
  return now.map((kept) => kept ?? rest.shift() ?? null) as Places;
};

export function useDeviceExports(projectId: string, { tell, fail }: { tell: (text: string) => void; fail: (text: string) => void }) {
  const [places, setPlaces] = useState(NONE);
  const shown = places.some(Boolean);

  const look = useLatest(async () => {
    if (!started().length) return;
    const all = (await api.listExports(projectId)).jobs;
    const ids = started();
    const own = all.filter((job) => ids.includes(job.id));
    const ended = own.filter((job) => !pending(job));
    keep(ids.filter((id) => !ended.some((job) => job.id === id)));
    setPlaces((before) => placed(before, own.filter(pending).sort((a, b) => a.createdAt - b.createdAt)));
    const failed = ended.find((job) => job.error);
    if (failed?.error) fail(failed.error);
    else if (WITHOUT_RECORDINGS && ended.some((job) => job.withoutRecordings)) tell(WITHOUT_RECORDINGS);
  });

  useEffect(() => void look.current().catch(() => {}), [projectId]);
  useEffect(() => {
    if (!shown) return;
    const timer = window.setInterval(() => void look.current().catch(() => {}), POLL_MS);
    return () => window.clearInterval(timer);
  }, [shown]);

  const start = async (on: Desktop, title: string, format: 'pdf' | 'pptx', mode: 'dark' | 'light') => {
    try {
      const file = await chooseExport(on, `${title}.${format}`);
      if (!file) return;
      const { job } = await api.startExport(projectId, format, mode, file);
      keep([...started(), job.id]);
      await look.current();
    } catch (err) {
      fail(failure(err, 'The export could not be started'));
    }
  };

  const rows = shown && (
    <div className="exports">
      {places.map((job, i) => (job ? <ExportRow key={i} job={job} /> : <span key={i} />))}
    </div>
  );
  return { start, rows };
}
