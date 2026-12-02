#!/usr/bin/env node
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

function xmlEscape(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function plistXml({ label, programArgs, workingDirectory, logPath, errPath, envVars = {}, keepAlive = false, startCalendarInterval = null }) {
  const argsXml = programArgs.map((a) => `    <string>${xmlEscape(a)}</string>`).join('\n');
  const envEntries = Object.entries(envVars)
    .map(([k, v]) => `    <key>${xmlEscape(k)}</key>\n    <string>${xmlEscape(v)}</string>`)
    .join('\n');
  const envXml = envEntries ? `  <key>EnvironmentVariables</key>\n  <dict>\n${envEntries}\n  </dict>\n` : '';
  const scheduleXml = startCalendarInterval
    ? `  <key>StartCalendarInterval</key>\n  <dict>\n    <key>Hour</key>\n    <integer>${startCalendarInterval.hour}</integer>\n    <key>Minute</key>\n    <integer>${startCalendarInterval.minute}</integer>\n  </dict>\n`
    : '';
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${xmlEscape(label)}</string>
  <key>ProgramArguments</key>
  <array>
${argsXml}
  </array>
  <key>WorkingDirectory</key>
  <string>${xmlEscape(workingDirectory)}</string>
  <key>RunAtLoad</key>
  <${keepAlive ? 'true' : 'false'}/>
  <key>KeepAlive</key>
  <${keepAlive ? 'true' : 'false'}/>
${scheduleXml}${envXml}  <key>StandardOutPath</key>
  <string>${xmlEscape(logPath)}</string>
  <key>StandardErrorPath</key>
  <string>${xmlEscape(errPath)}</string>
</dict>
</plist>
`;
}

export function renderLaunchAgents({
  repoRoot,
  dataDir,
  envFile,
  nodeBin = process.execPath,
  convexBin = '/opt/homebrew/bin/convex-local-backend',
  logDir = join(homedir(), 'Library', 'Logs'),
}) {
  const absRepo = resolve(repoRoot);
  const absData = resolve(dataDir);
  const absEnv = resolve(envFile);
  const convexDb = join(absData, 'convex', 'db.sqlite3');
  const convexStorage = join(absData, 'convex', 'storage');
  const envLoader = `set -a; [ -f "${absEnv}" ] && . "${absEnv}"; set +a; exec "${nodeBin}"`;

  return {
    'org.beeson.slides-convex.plist': plistXml({
      label: 'org.beeson.slides-convex',
      programArgs: [convexBin, '--port', '3210', '--site-proxy-port', '3211', '--local-storage', convexStorage, convexDb],
      workingDirectory: join(absData, 'convex'),
      logPath: join(logDir, 'slides-convex.log'),
      errPath: join(logDir, 'slides-convex.log'),
      keepAlive: true,
    }),
    'org.beeson.slides-server.plist': plistXml({
      label: 'org.beeson.slides-server',
      programArgs: ['/bin/sh', '-c', `${envLoader} --experimental-strip-types "${join(absRepo, 'app', 'server', 'main.ts')}"`],
      workingDirectory: absRepo,
      logPath: join(logDir, 'slides-server.log'),
      errPath: join(logDir, 'slides-server.log'),
      keepAlive: true,
    }),
    'org.beeson.slides-backup.plist': plistXml({
      label: 'org.beeson.slides-backup',
      programArgs: ['/bin/sh', '-c', `${envLoader} "${join(absRepo, 'app', 'ops', 'backup.mjs')}"`],
      workingDirectory: absRepo,
      logPath: join(logDir, 'slides-backup.log'),
      errPath: join(logDir, 'slides-backup.log'),
      keepAlive: false,
      startCalendarInterval: { hour: 3, minute: 15 },
    }),
  };
}

function parseFlags(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) continue;
    const eq = arg.indexOf('=');
    if (eq >= 0) out[arg.slice(2, eq)] = arg.slice(eq + 1);
    else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) out[arg.slice(2)] = argv[++i];
    else out[arg.slice(2)] = true;
  }
  return out;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const flags = parseFlags(process.argv.slice(2));
  const repoRoot = resolve(String(flags['repo-root'] || join(fileURLToPath(import.meta.url), '..', '..', '..')));
  const dataDir = resolve(String(flags['data-dir'] || join(homedir(), 'slides-data')));
  const envFile = resolve(String(flags['env-file'] || join(homedir(), '.config', 'beeson-slides', 'server.env')));
  const agentsDir = resolve(String(flags['out-dir'] || join(homedir(), 'Library', 'LaunchAgents')));
  const plists = renderLaunchAgents({
    repoRoot,
    dataDir,
    envFile,
    ...(flags['node-bin'] ? { nodeBin: String(flags['node-bin']) } : {}),
    ...(flags['convex-bin'] ? { convexBin: String(flags['convex-bin']) } : {}),
  });
  if (flags.write) {
    mkdirSync(agentsDir, { recursive: true });
    mkdirSync(join(dataDir, 'convex', 'storage'), { recursive: true });
    for (const [name, xml] of Object.entries(plists)) {
      const target = join(agentsDir, name);
      writeFileSync(target, xml, 'utf8');
      console.log(`Wrote ${target}`);
    }
  } else {
    for (const [name, xml] of Object.entries(plists)) {
      console.log(`=== ${name} ===\n${xml}`);
    }
  }
}
