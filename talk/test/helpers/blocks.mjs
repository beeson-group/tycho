import { Session } from 'node:inspector';

const session = new Session();
session.connect();

function ask(method, params) {
  let answer;
  session.post(method, params, (error, result) => {
    if (error) throw error;
    answer = result;
  });
  return answer;
}

ask('Profiler.enable');
ask('Profiler.startPreciseCoverage', { callCount: true, detailed: true });

export function blocksOf(run) {
  ask('Profiler.takePreciseCoverage');
  run();
  const scripts = ask('Profiler.takePreciseCoverage').result.filter(({ url }) => url.includes('/src/'));
  return scripts.flatMap((script) => script.functions.flatMap((f) => f.ranges)).reduce((sum, { count }) => sum + count, 0);
}
