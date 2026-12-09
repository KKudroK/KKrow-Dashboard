import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { matchingDifferences, relatedPairs, replicaPairs } from '../src/podDiffModel.ts';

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
    record(3, { diff_category: 'drift', detail_json: { side: 'changed' }, summary: 'Review note' }),
  ];
  assert.deepEqual(matchingDifferences(rows, 'drift', 'changed', ' NOTE ').map(item => item.diff_id), [3]);
  assert.deepEqual(matchingDifferences(rows, 'network', 'baseline_only'), []);
  assert.equal(rows.length, 3);
});
