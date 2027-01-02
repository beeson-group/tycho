import { createHash } from 'node:crypto';
import { run } from 'node:test';
import { tap } from 'node:test/reporters';
import { globSync } from 'node:fs';
import { basename } from 'node:path';
import { constants, setPriority } from 'node:os';

const SHARD_SEED = 499581;

const args = process.argv.slice(2);
const shard = args.map((arg) => /^--shard=(\d+)\/(\d+)$/.exec(arg)).find(Boolean);
const named = args.filter((arg) => !arg.startsWith('--'));
if (!named.length && !shard && !args.includes('--all')) {
  console.error('Name the test files to run, e.g. npm test -- test/editor-table.test.mjs. The whole suite is run by CI in each round, and here only with npm test -- --all.');
  process.exit(1);
}
if (!process.env.CI) setPriority(constants.priority.PRIORITY_LOW);
const shardOf = (file, total) => (createHash('sha256').update(`${SHARD_SEED}${basename(file)}`).digest().readUInt32BE() % total) + 1;
const files = (named.length ? named : globSync('test/*.test.mjs')).sort().filter((file) => !shard || shardOf(file, Number(shard[2])) === Number(shard[1]));
const timeout = Number(process.execArgv.find((arg) => arg.startsWith('--test-timeout='))?.split('=')[1]) || undefined;

let failed = 0;
const stream = run({ timeout, concurrency: true, files });
stream.on('test:fail', () => failed++);
for await (const chunk of stream.compose(tap)) process.stdout.write(chunk);
process.exit(failed ? 1 : 0);
