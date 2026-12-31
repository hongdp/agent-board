import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const dataDir = path.resolve(
  process.env.AGENT_BOARD_DATA_DIR || path.join(os.homedir(), '.local', 'share', 'agent-board'),
);
const locale = (process.env.AGENT_BOARD_LOCALE || '').trim();
const nodeBin = process.execPath;
const nodeDir = path.dirname(nodeBin);
const daemonEntry = path.join(repoRoot, 'dist', 'daemon', 'server.js');
const cliEntry = path.join(repoRoot, 'dist', 'cli', 'index.js');

function shellDoubleQuoteEscape(value) {
  return value.replace(/[\\"$`]/g, '\\$&');
}

function shellDefaultWordEscape(value) {
  return value.replace(/[\\"$`}]/g, '\\$&');
}

function systemdEnvEscape(value) {
  return value.replace(/%/g, '%%');
}

function systemdArgQuote(value) {
  const escaped = value.replace(/%/g, '%%').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  return /[\s"'\\]/.test(value) ? `"${escaped}"` : escaped;
}

if (!fs.existsSync(daemonEntry) || !fs.existsSync(cliEntry)) {
  throw new Error('Built artifacts missing — run npm run build first');
}

fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
fs.chmodSync(dataDir, 0o700);
fs.chmodSync(cliEntry, 0o755);

const systemdDir = path.join(os.homedir(), '.config', 'systemd', 'user');
fs.mkdirSync(systemdDir, { recursive: true });
const servicePath = path.join(systemdDir, 'agent-board.service');

const servicePathEnv = [...new Set([
  nodeDir,
  '/usr/local/sbin',
  '/usr/local/bin',
  '/usr/sbin',
  '/usr/bin',
  '/sbin',
  '/bin',
].filter(Boolean))].join(':');

const unit = `[Unit]
Description=Agent Board Cross-Project Ticket Daemon
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=${systemdEnvEscape(repoRoot)}
Environment=${systemdArgQuote(`PATH=${servicePathEnv}`)}
Environment=${systemdArgQuote(`AGENT_BOARD_DATA_DIR=${dataDir}`)}
Environment=AGENT_BOARD_HOST=127.0.0.1
Environment=AGENT_BOARD_PORT=8788${locale ? `\nEnvironment=${systemdArgQuote(`AGENT_BOARD_LOCALE=${locale}`)}` : ''}
ExecStart=${systemdArgQuote(nodeBin)} ${systemdArgQuote(daemonEntry)}
Restart=on-failure
RestartSec=5
KillMode=mixed
TimeoutStopSec=15

[Install]
WantedBy=default.target
`;

fs.writeFileSync(servicePath, unit, 'utf-8');

const binDir = path.join(os.homedir(), '.local', 'bin');
fs.mkdirSync(binDir, { recursive: true });
const cliWrapper = path.join(binDir, 'agent-board');
if (fs.existsSync(cliWrapper) || fs.lstatSync(cliWrapper, { throwIfNoEntry: false })) {
  fs.rmSync(cliWrapper, { force: true });
}

const wrapperScript = `#!/usr/bin/env sh
export AGENT_BOARD_DATA_DIR="\${AGENT_BOARD_DATA_DIR:-${shellDefaultWordEscape(dataDir)}}"
exec "${shellDoubleQuoteEscape(nodeBin)}" "${shellDoubleQuoteEscape(cliEntry)}" "$@"
`;
fs.writeFileSync(cliWrapper, wrapperScript, { encoding: 'utf-8', mode: 0o755 });
fs.chmodSync(cliWrapper, 0o755);

execFileSync('systemctl', ['--user', 'daemon-reload'], { stdio: 'inherit' });
execFileSync('systemctl', ['--user', 'enable', 'agent-board.service'], { stdio: 'inherit' });
execFileSync('systemctl', ['--user', 'restart', 'agent-board.service'], { stdio: 'inherit' });

console.log(`Installed systemd unit: ${servicePath}`);
console.log(`Installed CLI wrapper: ${cliWrapper}`);
console.log(`Data dir: ${dataDir}`);
