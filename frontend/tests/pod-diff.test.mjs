import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { comparisonItem, comparisonRows, hasDifferentValues, matchingDifferences, relatedPairs, replicaPairs, replicaSelection } from '../src/podDiffModel.ts';

const record = (diff_id, extra = {}) => ({
  diff_id,
  workload_stem: 'shop/order-worker',
  baseline_node_id: 'n1',
  baseline_pod_uid: 'base',
  baseline_pod_name: 'worker',
  candidate_node_id: 'n2',
  candidate_pod_uid: 'other',
  candidate_pod_name: 'worker',
  diff_category: 'network',
  severity: 'medium',
  summary: 'candidate_only internal_socket: receiver',
  detail_json: { side: 'candidate_only' },
  ...extra,
});

test('comparison pairs use the stored Pod UIDs and nodes, even when names match', () => {
  const pairs = replicaPairs([record(4), record(3, { candidate_node_id: 'n3' }), record(1)]);
  assert.equal(pairs.length, 2);
  assert.deepEqual(relatedPairs(pairs, 'other', 'n2')[0].records.map(item => item.diff_id), [1, 4]);
  assert.equal(relatedPairs(pairs, 'base', 'n1').length, 2);
  assert.equal(relatedPairs(pairs, 'worker').length, 0);
});

test('category, side and case-insensitive search intersect without changing the stored rows', () => {
  const rows = [
    record(1),
    record(2, { diff_category: 'drift', detail_json: { side: 'baseline_only' } }),
    record(3, { diff_category: 'drift', detail_json: { side: 'changed', path: 'Review note' } }),
  ];
  assert.deepEqual(matchingDifferences(rows, 'drift', 'changed', ' NOTE ').map(item => item.diff_id), [3]);
  assert.deepEqual(matchingDifferences(rows, 'network', 'baseline_only'), []);
  assert.equal(rows.length, 3);
});

test('changing workloads drops a pair from the previous workload and keeps both candidates available', () => {
  const pairs = replicaPairs([
    record(1),
    record(2, { candidate_pod_uid: 'other-2', candidate_pod_name: 'worker-2' }),
    record(3, { workload_stem: 'shop/report-worker', baseline_pod_uid: 'report-base', candidate_pod_uid: 'report-other' }),
  ]);
  const order = replicaSelection(pairs, 'shop/order-worker');
  assert.equal(order.workloadPairs.length, 2);
  const next = replicaSelection(pairs, 'shop/order-worker', order.workloadPairs[1].id);
  assert.equal(next.pair.candidate.uid, 'other-2');
  const report = replicaSelection(pairs, 'shop/report-worker', next.pair.id);
  assert.equal(report.pair.baseline.uid, 'report-base');
  assert.equal(report.workloadPairs.length, 1);
  assert.equal(replicaSelection(pairs, undefined, report.pair.id).activeWorkload, 'shop/report-worker');
  assert.equal(replicaSelection([], 'unknown').pair, undefined);
});

test('search matches the item and both displayed values, including wrapped text', () => {
  const rows = [
    record(1, {
      diff_category: 'runtime_object',
      detail_json: { side: 'changed', field_path: 'job.status', baseline_value: '대기 중', candidate_value: 'Worker READY' },
    }),
    record(2, {
      detail_json: { side: 'candidate_only', internal: { peer: { pod_name: 'checkout-api' }, service_endpoint: '10.42.0.7:8080' } },
    }),
  ];
  const find = query => matchingDifferences(rows, undefined, undefined, query).map(row => row.diff_id);
  assert.deepEqual(find('job.status'), [1]);
  assert.deepEqual(find('대기 중'), [1]);
  assert.deepEqual(find('worker ready'), [1]);
  assert.deepEqual(find('checkout-api   10.42.0.7:8080'), [2]);
  assert.deepEqual(find('Not observed'), [2]);
  assert.deepEqual(find('candidate_only internal_socket'), []);
});

test('different values include observations on only one side', () => {
  const rows = [
    record(1, { detail_json: { side: 'changed', baseline_value: 'same', candidate_value: 'same' } }),
    record(2, { detail_json: { side: 'changed', baseline_value: 'before', candidate_value: 'after' } }),
    record(3, { detail_json: { side: 'baseline_only' } }),
    record(4, { detail_json: { side: 'candidate_only' } }),
    record(5, { detail_json: {} }),
    record(6, { detail_json: { side: 'changed', baseline_value: null, candidate_value: 'after' } }),
    record(7, { detail_json: { side: 'changed', baseline_value: 0, candidate_value: false } }),
  ];
  assert.deepEqual(rows.filter(hasDifferentValues).map(row => row.diff_id), [2, 3, 4, 7]);
});

test('runtime object labels describe logs without relabeling other fields', () => {
  const runtimeObject = detail_json => record(1, { diff_category: 'runtime_object', detail_json });
  assert.equal(comparisonItem(runtimeObject({ type_name: '[]uint8', field_path: 'value',
    baseline_value: '2026/12/09 12:59:43 worker is ready\n', candidate_value: '2026/12/09 12:59:46.123456 worker is ready\n',
  })), 'Log message');
  assert.equal(comparisonItem(runtimeObject({ type_name: '[]uint8', field_path: 'value', baseline_value: '2026/12/09 12:59:43' })), 'value');
  assert.equal(comparisonItem(runtimeObject({ type_name: '[]uint8' })), '[]uint8 object');
});

test('both comparison views hide byte slice counts and keep network and log differences', () => {
  const runtime = (id, fields) => record(id, { diff_category: 'runtime_object', detail_json: { side: 'candidate_only', ...fields } });
  const rows = [record(1), runtime(2, { type_name: '[]uint8', baseline_count: 1, candidate_count: 2 }),
    runtime(3, { type_name: '[]byte', baseline_count: 0, candidate_count: 1 }),
    runtime(4, { type_name: '[]uint8', field_path: 'value', candidate_value: '2026/12/09 12:59:46 worker is ready' }),
    runtime(5, { type_name: 'other', baseline_count: 1, candidate_count: 2 })];
  for (const differentOnly of [false, true]) {
    assert.deepEqual(comparisonRows(rows, differentOnly).map(row => row.diff_id), [1, 4, 5]);
  }
});
