import { execFile } from 'node:child_process';

const EVERY_MS = 10_000;
const NORMAL = 1;

const readPressure = () =>
  new Promise<number>((done) =>
    execFile('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_vm_pressure_level'], (error, out) => done(error ? NORMAL : Number(out) || NORMAL)),
  );

export function watchMemory(tell: (short: boolean) => void, read = readPressure, every = EVERY_MS): () => void {
  let short = false;
  const timer = setInterval(() => {
    void read().then((level) => {
      if (level > NORMAL === short) return;
      short = !short;
      tell(short);
    });
  }, every);
  return () => clearInterval(timer);
}
