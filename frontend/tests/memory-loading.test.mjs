import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { after, test } from 'node:test';

const require = createRequire(import.meta.url);
const fromVite = createRequire(require.resolve('vite'));
const directory = mkdtempSync(join(tmpdir(), 'memory-loading-'));
after(() => rmSync(directory, { recursive: true, force: true }));
const bundle = await fromVite('esbuild').build({
  stdin: {
    contents: `import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import { MemoryRecords } from './src/live/MemoryEvidence';
      import { SkeletonText } from './src/Skeleton';
      export function render(props) {
        return renderToStaticMarkup(<MemoryRecords {...props}
          render={(row, loading) => <h3 data-preview-detail={loading || undefined}>
            {loading ? <SkeletonText>{row.label}</SkeletonText> : row.label}
          </h3>}/>);
      }`,
    resolveDir: resolve(import.meta.dirname, '..'), loader: 'tsx',
  },
  bundle: true, platform: 'node', format: 'cjs', write: false, loader: { '.css': 'empty' },
});
const file = join(directory, 'render.cjs');
writeFileSync(file, bundle.outputFiles[0].contents);
globalThis.document = { getElementById: () => null };
const { render } = require(file);
delete globalThis.document;

const activeCase = { case_id: 'case', run_id: 'run' };
const props = {
  title: 'Records', detailTitle: 'Details', detailLabels: ['State'], empty: 'No evidence.',
  query: { loading: true, retry() {} }, activeCase, english: true, showSource: false,
  page: 1, changePage() {}, scopeKey: 'process', identify: row => row.id,
  select: row => '#/' + row.id, columns: [{ label: 'Name', cell: row => row.label }],
};
const preview = {
  ...activeCase, status: 'available', total: 5, offset: 0, limit: 1,
  items: [{ id: 'fd1', label: 'FD 1 / Pipe' }],
};

test('known memory records preview both the table and matching detail', () => {
  const html = render({ ...props, preview });
  assert.match(html, /skeleton-table-row/);
  assert.match(html, /data-preview-detail="true"/);
  assert.match(html, /FD 1 \/ Pipe/);
  assert.match(html, /inert=""/);
});

test('empty and unavailable previews never render skeleton records', () => {
  for (const status of ['available', 'unavailable']) {
    const html = render({ ...props, previewTotal: 10, preview: { ...preview, status, total: 0, items: [] } });
    assert.match(html, /No evidence\./);
    assert.doesNotMatch(html, /skeleton-table-row|skeleton-line|<table/);
  }
});

test('another analysis cannot supply a preview or an empty-result claim', () => {
  const html = render({ ...props, preview: { ...preview, run_id: 'other-run' } });
  assert.doesNotMatch(html, /FD 1 \/ Pipe|skeleton-table-row|<table|No evidence\./);
});

test('unavailable evidence suppresses stale preview rows and details', () => {
  const html = render({ ...props, preview: { ...preview, status: 'unavailable' } });
  assert.match(html, /No evidence\./);
  assert.doesNotMatch(html, /FD 1 \/ Pipe|skeleton-table-row|skeleton-line|<table/);
});

test('a selected record outside the preview is not replaced by the first record', () => {
  const html = render({ ...props, preview, selectedId: 'fd2' });
  assert.doesNotMatch(html, /data-preview-detail="true"/);
});
