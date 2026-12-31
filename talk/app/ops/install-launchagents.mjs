#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';

function xmlEscape(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function plistXml({ label, programArgs, workingDirectory, logPath, errPath, envVars = {}, keepAlive = false, processType = null, startCalendarInterval = null }) {
  const argsXml = programArgs.map((a) => `    <string>${xmlEscape(a)}</string>`).join('\n');
  const envEntries = Object.entries(envVars)
    .map(([k, v]) => `    <key>${xmlEscape(k)}</key>\n    <string>${xmlEscape(v)}</string>`)
    .join('\n');
  const envXml = envEntries ? `  <key>EnvironmentVariables</key>\n  <dict>\n${envEntries}\n  </dict>\n` : '';
  const scheduleXml = startCalendarInterval
    ? `  <key>StartCalendarInterval</key>\n  <dict>\n    <key>Hour</key>\n    <integer>${startCalendarInterval.hour}</integer>\n    <key>Minute</key>\n    <integer>${startCalendarInterval.minute}</integer>\n  </dict>\n`
    : '';
  const processTypeXml = processType ? `  <key>ProcessType</key>\n  <string>${xmlEscape(processType)}</string>\n` : '';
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
${processTypeXml}${scheduleXml}${envXml}  <key>StandardOutPath</key>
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
  convex = false,
}) {
  const absRepo = resolve(repoRoot);
  const absData = resolve(dataDir);
  const absEnv = resolve(envFile);
  const convexDb = join(absData, 'convex', 'db.sqlite3');
  const convexStorage = join(absData, 'convex', 'storage');
  const envVars = { TYCHO_TALK_DATA_DIR: absData };

  const convexAgent = {
    'org.beeson.tycho-talk-convex.plist': plistXml({
      label: 'org.beeson.tycho-talk-convex',
      programArgs: [convexBin, '--port', '3210', '--site-proxy-port', '3211', '--local-storage', convexStorage, convexDb],
      workingDirectory: join(absData, 'convex'),
      logPath: join(logDir, 'tycho-talk-convex.log'),
      errPath: join(logDir, 'tycho-talk-convex.log'),
      envVars,
      keepAlive: true,
      processType: 'Interactive',
    }),
  };

  return {
    ...(convex ? convexAgent : {}),
    'org.beeson.tycho-talk-server.plist': plistXml({
      label: 'org.beeson.tycho-talk-server',
      programArgs: [nodeBin, '--experimental-strip-types', `--env-file=${absEnv}`, join(absRepo, 'app', 'server', 'main.ts')],
      workingDirectory: absRepo,
      logPath: join(logDir, 'tycho-talk-server.log'),
      errPath: join(logDir, 'tycho-talk-server.log'),
      envVars,
      keepAlive: true,
      processType: 'Interactive',
    }),
    'org.beeson.tycho-talk-backup.plist': plistXml({
      label: 'org.beeson.tycho-talk-backup',
      programArgs: [nodeBin, `--env-file=${absEnv}`, join(absRepo, 'app', 'ops', 'backup.mjs')],
      workingDirectory: absRepo,
      logPath: join(logDir, 'tycho-talk-backup.log'),
      errPath: join(logDir, 'tycho-talk-backup.log'),
      envVars: { ...envVars, PATH: '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin' },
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

function invokedDirectly() {
  try {
    return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (invokedDirectly()) {
  const flags = parseFlags(process.argv.slice(2));
  const repoRoot = resolve(String(flags['repo-root'] || join(fileURLToPath(import.meta.url), '..', '..', '..')));
  const dataDir = resolve(String(flags['data-dir'] || join(homedir(), 'tycho-talk-data')));
  const envFile = resolve(String(flags['env-file'] || join(homedir(), '.config', 'tycho-talk', 'server.env')));
  const agentsDir = resolve(String(flags['out-dir'] || join(homedir(), 'Library', 'LaunchAgents')));
  const settingsFileExists = existsSync(envFile) && statSync(envFile).isFile();
  const convex = settingsFileExists && !!parseEnv(readFileSync(envFile, 'utf8')).TYCHO_TALK_CONVEX_URL?.trim();
  const plists = renderLaunchAgents({
    repoRoot,
    dataDir,
    envFile,
    convex,
    ...(flags['node-bin'] ? { nodeBin: String(flags['node-bin']) } : {}),
    ...(flags['convex-bin'] ? { convexBin: String(flags['convex-bin']) } : {}),
  });
  if (flags.write) {
    if (!settingsFileExists) {
      console.error(`the settings file does not exist: ${envFile}`);
      process.exit(1);
    }
    mkdirSync(agentsDir, { recursive: true });
    if (convex) mkdirSync(join(dataDir, 'convex', 'storage'), { recursive: true });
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
