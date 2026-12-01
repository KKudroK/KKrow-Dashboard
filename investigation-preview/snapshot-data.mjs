import { renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

async function read(origin, path) {
  const response = await fetch(origin + '/api/v1' + path, { signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw new Error(path + ': HTTP ' + response.status);
  return response.json();
}

async function pages(origin, path) {
  const items = [];
  while (true) {
    const separator = path.includes('?') ? '&' : '?';
    const page = await read(origin, path + separator + 'limit=200&offset=' + items.length);
    items.push(...page.items);
    if (items.length >= page.total) return items;
    if (!page.items.length) throw new Error(path + ': incomplete page');
  }
}

function publish(dir, filename, value) {
  const target = join(dir, filename);
  const temporary = target + '.' + process.pid + '.tmp';
  writeFileSync(temporary, JSON.stringify(value));
  renameSync(temporary, target);
}

export async function exportSnapshotData(origin, dir) {
  const address = new URL(origin);
  if (address.protocol !== 'http:' || address.hostname !== '127.0.0.1' || address.pathname !== '/'
    || address.username || address.password || !address.port || address.search || address.hash) {
    throw new Error('Expected a local dashboard origin');
  }
  const tasks = [
    read(address.origin, '/case').then(data => publish(dir, 'preview-case.json', data)),
    pages(address.origin, '/processes').then(data => publish(dir, 'preview-processes.json', data)),
  ];
  const results = await Promise.allSettled(tasks);
  const errors = results.filter(entry => entry.status === 'rejected');
  if (errors.length) throw new AggregateError(errors.map(entry => entry.reason), 'Some preview data could not be prepared');
}

if (import.meta.main) {
  const [origin, dir] = process.argv.slice(2);
  if (!origin || !dir) throw new Error('Usage: node snapshot-data.mjs <local dashboard origin> <preview directory>');
  await exportSnapshotData(origin, dir);
}
