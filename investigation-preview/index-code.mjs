import { createHash } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { clueAvailabilityPath, codeIndexPath, codeSourcePath, functionMenuPath, isInvestigationClue } from './code-index.ts';
import { codeEvidence } from './evidence.ts';

function isInside(root, path) {
  const name = relative(root, path);
  return name !== '..' && !name.startsWith('..' + sep) && !isAbsolute(name);
}

function openDatabase(path) {
  return new DatabaseSync(path, { readOnly: true, enableLoadExtension: false });
}

function nodeSources(root) {
  const db = openDatabase(join(root, 'analysis.db'));
  try {
    const columns = db.prepare('SELECT name FROM pragma_table_info(?)').all('capture_nodes').map(row => row.name);
    const hasNodes = ['node_id', 'node_name', 'sub_output_dir'].every(name => columns.includes(name));
    const nodes = hasNodes ? db.prepare(
      "SELECT node_id, node_name, sub_output_dir FROM capture_nodes WHERE sub_output_dir IS NOT NULL AND sub_output_dir <> ''",
    ).all() : [];
    if (nodes.length) {
      return nodes.flatMap(node => {
        const path = resolve(root, node.sub_output_dir);
        if (!isInside(root, path) || !existsSync(join(path, 'analysis.db'))) return [];
        const dir = realpathSync(path);
        return isInside(root, dir) ? [{ dir, nodeId: node.node_id, clustered: true }] : [];
      });
    }
    const runs = db.prepare('SELECT name FROM pragma_table_info(?)').all('analysis_runs').map(row => row.name);
    const run = runs.includes('node_name') ? db.prepare('SELECT node_name FROM analysis_runs LIMIT 1').get() : undefined;
    const node = columns.includes('node_id') && columns.includes('node_name')
      ? db.prepare('SELECT node_id FROM capture_nodes WHERE node_name = ? LIMIT 1').get(run?.node_name ?? '') : undefined;
    return [{ dir: root, nodeId: node?.node_id ?? run?.node_name ?? '', clustered: false }];
  } finally {
    db.close();
  }
}

function indexSource({ dir, nodeId, clustered }, saveSource) {
  const database = realpathSync(join(dir, 'analysis.db'));
  if (!isInside(dir, database)) return new Map();
  const db = openDatabase(database);
  const descriptors = new Map();
  const read = record => {
    if (!record?.path || !Number.isSafeInteger(record.byte_offset) || record.byte_offset < 0
      || !Number.isSafeInteger(record.byte_length) || record.byte_length < 1 || record.byte_length > 16 * 1024 * 1024) {
      throw new Error('Invalid record position');
    }
    let fd = descriptors.get(record.path);
    if (fd === undefined) {
      const path = resolve(dir, record.path);
      if (!isInside(dir, path)) throw new Error('Record is outside the analysis directory');
      const stored = realpathSync(path);
      if (!isInside(dir, stored)) throw new Error('Record is outside the analysis directory');
      fd = openSync(stored, 'r');
      descriptors.set(record.path, fd);
    }
    const contents = Buffer.allocUnsafe(record.byte_length);
    if (readSync(fd, contents, 0, contents.length, record.byte_offset) !== contents.length) throw new Error('Short record');
    const recordData = JSON.parse(contents.toString('utf8'));
    return recordData?.payload ?? recordData;
  };
  try {
    const rows = db.prepare(`
      SELECT u.unit_id, u.target_id, u.name, range.start_addr, range.end_addr,
             rep.kind, ref.path, ref.byte_offset, ref.byte_length
      FROM code_units u
      LEFT JOIN code_ranges range ON range.unit_id = u.unit_id AND range.ordinal = 0
      LEFT JOIN code_representations rep ON rep.unit_id = u.unit_id AND rep.kind IN ('rust_like', 'pseudocode', 'control_flow')
      LEFT JOIN record_refs ref ON ref.record_id = rep.record_id
      ORDER BY u.target_id, u.unit_id, rep.kind, rep.record_id
    `).iterate();
    const targets = new Map();
    let unit;
    const collect = () => {
      if (!unit) return;
      const { target, functionId, row, views } = unit;
      const index = targets.get(target) ?? { total: 0, checked: 0, functions: [], menu: [] };
      targets.set(target, index);
      index.total++;
      const fn = {
        id: functionId, target_id: target, name: row.name, start_addr: row.start_addr, end_addr: row.end_addr,
        representations: [...views.keys()].map(kind => kind + ':stored'),
      };
      index.menu.push(fn);
      let complete = true;
      const representation = kind => {
        const record = views.get(kind);
        if (!record) return undefined;
        try { return read(record); } catch { complete = false; return undefined; }
      };
      const source = representation('rust_like') ?? representation('pseudocode');
      const code = source?.code ?? source?.text ?? source?.source;
      const cfg = representation('control_flow');
      if (typeof code !== 'string' && !cfg) return;
      let findings;
      try {
        findings = codeEvidence(typeof code === 'string' ? { ...source, code } : undefined, cfg);
      } catch {
        return;
      }
      const evidence = findings.map(item => {
        if (!item.source.call) return item;
        const { pc, target, targetName } = item.source.call;
        return { ...item, source: { ...item.source, call: { pc, target, targetName, arguments: [] } } };
      });
      if (complete) index.checked++;
      if (evidence.length) {
        if (typeof code === 'string') saveSource(functionId, { code, mode: source.mode });
        index.functions.push({ ...fn, evidence });
      }
    };
    for (const row of rows) {
      if (!row.target_id || !row.unit_id) continue;
      if (!unit || unit.row.target_id !== row.target_id || unit.row.unit_id !== row.unit_id) {
        collect();
        const hash = createHash('sha256').update(JSON.stringify([nodeId, row.target_id, row.unit_id])).digest('hex');
        unit = {
          row, target: clustered ? nodeId + ':' + row.target_id : row.target_id,
          functionId: 'function_' + hash, views: new Map(),
        };
      }
      if (row.kind && !unit.views.has(row.kind)) unit.views.set(row.kind, row);
    }
    collect();
    return targets;
  } finally {
    for (const fd of descriptors.values()) closeSync(fd);
    db.close();
  }
}

export function exportCodeIndex(caseDir, guiDir) {
  const root = realpathSync(caseDir);
  mkdirSync(join(guiDir, 'code-source'), { recursive: true });
  mkdirSync(join(guiDir, 'function-menu'), { recursive: true });
  const saveSource = (id, source) => writeFileSync(join(guiDir, codeSourcePath(id)), JSON.stringify(source));
  const availability = new Map();
  for (const source of nodeSources(root)) {
    let targets;
    try { targets = indexSource(source, saveSource); } catch (error) {
      console.warn('Automatic code overview unavailable for ' + source.dir + ': ' + error.message);
      continue;
    }
    for (const [target, { menu, ...index }] of targets) {
      const path = join(guiDir, codeIndexPath(target));
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, JSON.stringify(index));
      writeFileSync(join(guiDir, functionMenuPath(target)), JSON.stringify(menu));
      const hasClues = index.functions.some(fn => fn.evidence.some(isInvestigationClue));
      availability.set(target, hasClues);
    }
  }
  writeFileSync(join(guiDir, clueAvailabilityPath), JSON.stringify(Object.fromEntries(availability)));
  console.log('Automatic code overview: ' + availability.size + ' targets');
}

if (import.meta.main) {
  const [caseDir, guiDir] = process.argv.slice(2);
  if (!caseDir || !guiDir) throw new Error('Usage: node index-code.mjs <analysis directory> <preview directory>');
  exportCodeIndex(caseDir, guiDir);
}
