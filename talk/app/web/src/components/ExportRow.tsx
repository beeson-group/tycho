import { leftOutOf } from '../../../../src/left-out.ts';
import type { ExportJob } from '../api.ts';
import { Action } from './ui.tsx';

export const NOT_STARTED = 'The export could not be started';
const EXPORT_STATES = { queued: 'Waiting', running: 'Building' } as const;

export function ExportRow({ job, href, onAgain }: { job: ExportJob; href?: string; onAgain?: () => Promise<null> }) {
  const leftOut = leftOutOf(job.message);
  const name = (
    <span className="grow">
      {job.format.toUpperCase()}, {job.mode}
      {leftOut && <span className="left-out">{leftOut}</span>}
    </span>
  );
  if (job.status === 'failed')
    return (
      <details className="export">
        <summary className="row">
          {name}
          <span className="btn plain danger">Failed…</span>
        </summary>
        <p className="error">{job.error}</p>
      </details>
    );
  return (
    <div className="export">
      <div className="row">
        {name}
        {job.status === 'done' && (
          <a className="btn primary" href={href}>
            Download
          </a>
        )}
        {job.status === 'expired' && onAgain && (
          <>
            <span className="muted">Expired</span>
            <Action run={onAgain}>Export Again</Action>
          </>
        )}
        {(job.status === 'queued' || job.status === 'running') && <span className="muted">{EXPORT_STATES[job.status]}</span>}
      </div>
      {job.status === 'running' && (
        <div className="progress">
          <div style={{ width: `${Math.round(job.progress)}%` }} />
        </div>
      )}
    </div>
  );
}
