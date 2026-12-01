import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { exportCodeIndex } from './index-code.mjs';
import { exportSnapshotData } from './snapshot-data.mjs';

const preview = dirname(fileURLToPath(import.meta.url));
const repo = dirname(preview);
const buildRoot = resolve(repo, '../kkudrok_GUI-build');
const [directory, port = '0', executable = join(buildRoot, 'rust/debug/rrudrok-dashboard.exe')] = process.argv.slice(2);
if (!directory || !/^\d+$/.test(port) || Number(port) > 65535) {
  throw new Error('Usage: node investigation-preview/start.mjs <analysis directory> [port] [dashboard executable]');
}

const caseDir = realpathSync(directory);
const caseDb = join(caseDir, 'analysis.db');
if (!existsSync(caseDb)) throw new Error('The analysis directory must contain analysis.db.');
const serverExe = realpathSync(executable);
const previewBuild = join(buildRoot, 'investigation-preview');
mkdirSync(previewBuild, { recursive: true });
const guiDir = mkdtempSync(join(previewBuild, 'run-'));

const vite = join(repo, 'node_modules/vite/bin/vite.js');
const build = spawnSync(process.execPath, [vite, 'build', preview, '--outDir', guiDir, '--emptyOutDir'], {
  cwd: repo,
  stdio: 'inherit',
  windowsHide: true,
});
if (build.error) throw build.error;
if (build.status !== 0) process.exit(build.status || 1);

function readDescriptors(path) {
  const db = new DatabaseSync(path, { readOnly: true, enableLoadExtension: false });
  try {
    const columns = table => new Set(db.prepare('SELECT name FROM pragma_table_info(?)').all(table).map(row => row.name));
    const processColumns = columns('processes');
    const fdColumns = columns('kernel_fds');
    const required = ['id', 'process_key', 'fd', 'kind', 'path'];
    if (!processColumns.has('process_key') || !required.every(name => fdColumns.has(name))) return null;
    const node = columns('analysis_runs').has('node_name')
      ? db.prepare('SELECT DISTINCT node_name FROM analysis_runs WHERE node_name IS NOT NULL LIMIT 2').all() : [];
    const nodeName = node.length === 1 ? node[0].node_name : null;
    if (!processColumns.has('node_name') && !nodeName) return null;
    const descriptorFields = ['inode_address', 'unlinked', 'json_pointer'].map(name =>
      fdColumns.has(name) ? 'f.' + name : 'NULL AS ' + name);
    const processNode = processColumns.has('node_name') ? "coalesce(nullif(p.node_name, ''), ?)" : '?';
    return db.prepare(`
      SELECT ${processNode} AS node_name, p.process_key, cast(f.id AS TEXT) AS id,
             f.fd, f.path, ${descriptorFields.join(', ')}
      FROM kernel_fds f
      JOIN processes p ON p.process_key = f.process_key
      WHERE f.kind = 'file' AND f.path IS NOT NULL AND f.path <> ''
      ORDER BY f.fd, f.id
    `).all(nodeName);
  } finally {
    db.close();
  }
}

function exportFileEvidence() {
  const nodesDir = join(caseDir, 'nodes');
  const paths = [caseDb];
  if (existsSync(nodesDir)) {
    for (const entry of readdirSync(nodesDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const nodeDb = join(nodesDir, entry.name, 'analysis.db');
      if (existsSync(nodeDb)) paths.push(nodeDb);
    }
  }
  const supported = [];
  const unavailable = [];
  for (const path of paths) {
    try {
      const rows = readDescriptors(path);
      if (rows === null) unavailable.push(path);
      else supported.push({ path, rows });
    } catch (error) {
      unavailable.push(path);
      console.warn('File evidence could not be read from ' + path + ': ' + error.message);
    }
  }
  // When both DBs have descriptors for a process, keep the node DB's records and their original IDs.
  const byProcess = new Map();
  for (const { path, rows } of supported) {
    const grouped = new Map();
    for (const { node_name, process_key, ...row } of rows) {
      if (!node_name || !process_key) continue;
      const key = JSON.stringify([node_name, process_key]);
      const entries = grouped.get(key) || [];
      entries.push({ ...row, database: path === caseDb ? 'analysis.db' : 'nodes/' + basename(dirname(path)) + '/analysis.db' });
      grouped.set(key, entries);
    }
    for (const [key, entries] of grouped) byProcess.set(key, entries);
  }
  writeFileSync(join(guiDir, 'file-evidence.json'), JSON.stringify({
    status: !supported.length ? 'unavailable' : unavailable.length ? 'partial' : 'available',
    by_process: Object.fromEntries(byProcess),
  }));
}

exportFileEvidence();
exportCodeIndex(caseDir, guiDir);
const caseName = basename(caseDir) === 'analysis' ? basename(dirname(caseDir)) : basename(caseDir);
const child = spawn(serverExe, [
  '--case-dir', caseDir, '--case-id', caseName, '--gui-dir', guiDir, '--port', port,
], { stdio: ['inherit', 'pipe', 'inherit'], windowsHide: true });
let output = '';
let preparing = false;
child.stdout.setEncoding('utf8').on('data', chunk => {
  process.stdout.write(chunk);
  if (preparing) return;
  output = (output + chunk).slice(-4096);
  const origin = output.match(/Dashboard: (http:\/\/127\.0\.0\.1:\d+)/)?.[1];
  if (!origin) return;
  preparing = true;
  exportSnapshotData(origin, guiDir)
    .then(() => console.log('Preview data ready: ' + origin))
    .catch(error => console.warn('Some preview data will be read from the API: ' + error.message));
});
child.once('error', error => { console.error(error.message); process.exitCode = 1; });
child.once('exit', code => { process.exitCode = code ?? 1; });
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => child.kill());
