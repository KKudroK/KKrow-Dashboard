export type PodDiffRecord = {
  diff_id: number;
  workload_stem: string;
  baseline_node_id: string;
  baseline_pod_uid: string;
  baseline_pod_name: string | null;
  candidate_node_id: string;
  candidate_pod_uid: string;
  candidate_pod_name: string | null;
  diff_category: string;
  severity: string;
  summary: string;
  detail_json: unknown;
};

export type PodRef = { id: string; uid: string; node: string; name: string };
export type ReplicaPair = { id: string; baseline: PodRef; candidate: PodRef; workload: string; records: PodDiffRecord[] };

export const diffCategories = [
  { id: 'process', name: 'Processes' },
  { id: 'drift', name: 'Files' },
  { id: 'network', name: 'Network' },
  { id: 'runtime_object', name: 'Go Objects' },
  { id: 'goroutine', name: 'Goroutines' },
  { id: 'secret', name: 'Secrets' },
] as const;

export const sides = [
  { id: 'candidate_only', name: 'Comparison only' },
  { id: 'baseline_only', name: 'Baseline only' },
  { id: 'changed', name: 'Changed' },
] as const;

type RecordFields = Record<string, unknown>;
export const fields = (value: unknown): RecordFields =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as RecordFields : {};
export const text = (value: unknown) => typeof value === 'string' && value.trim() ? value : undefined;
export const detail = (row: PodDiffRecord) => fields(row.detail_json);
export const categoryLabel = (value: string) => diffCategories.find(category => category.id === value)?.name ?? value;
export const sideLabel = (row: PodDiffRecord) => sides.find(side => side.id === detail(row).side)?.name;

function podRef(node: string, uid: string, name: string | null): PodRef {
  return { id: JSON.stringify([node, uid]), uid, node, name: text(name) ?? uid };
}

export function replicaPairs(rows: readonly PodDiffRecord[]): ReplicaPair[] {
  const pairs = new Map<string, ReplicaPair>();
  for (const row of rows) {
    const baseline = podRef(row.baseline_node_id, row.baseline_pod_uid, row.baseline_pod_name);
    const candidate = podRef(row.candidate_node_id, row.candidate_pod_uid, row.candidate_pod_name);
    const id = JSON.stringify([baseline.node, baseline.uid, candidate.node, candidate.uid]);
    const pair = pairs.get(id);
    if (pair) pair.records.push(row);
    else pairs.set(id, { id, baseline, candidate, workload: row.workload_stem, records: [row] });
  }
  for (const pair of pairs.values()) pair.records.sort((a, b) => a.diff_id - b.diff_id);
  return [...pairs.values()].sort((a, b) => a.workload.localeCompare(b.workload) ||
    a.baseline.name.localeCompare(b.baseline.name) || a.candidate.name.localeCompare(b.candidate.name) ||
    a.id.localeCompare(b.id));
}

export function relatedPairs(pairs: readonly ReplicaPair[], uid?: string, node?: string) {
  return uid ? pairs.filter(pair => [pair.baseline, pair.candidate].some(pod => pod.uid === uid && (!node || pod.node === node))) : pairs;
}

export function replicaSelection(pairs: readonly ReplicaPair[], workload?: string, pairId?: string) {
  const workloads = [...new Set(pairs.map(pair => pair.workload))];
  const requestedPair = pairs.find(pair => pair.id === pairId);
  const activeWorkload = workload && workloads.includes(workload) ? workload : requestedPair?.workload ?? workloads[0];
  const workloadPairs = pairs.filter(pair => pair.workload === activeWorkload);
  const pair = workloadPairs.find(pair => pair.id === pairId) ?? workloadPairs[0];
  return { workloads, activeWorkload, workloadPairs, pair };
}

export function matchingDifferences(rows: readonly PodDiffRecord[], category?: string, side?: string, search = '') {
  const needle = search.trim().toLocaleLowerCase();
  return rows.filter(row => (!category || category === row.diff_category) && (!side || side === detail(row).side) &&
    (!needle || [row.summary, categoryLabel(row.diff_category), sideLabel(row), row.severity]
      .some(value => value?.toLocaleLowerCase().includes(needle))));
}

export function differenceTitle(row: PodDiffRecord) {
  const info = detail(row);
  if (row.diff_category === 'process' && info.comm) return `${info.comm} (PID ${info.host_pid})`;
  if (row.diff_category === 'drift' && info.path) return String(info.path);
  if (row.diff_category === 'network' && info.summary) return String(info.summary);
  if (row.diff_category === 'goroutine') return 'Goroutine counts and top functions';
  if (row.diff_category === 'secret' && info.secret_kind === 'symmetric_key') return 'Symmetric key';
  return row.summary.replace(/^(candidate_only|baseline_only) /, '').replace(/ \((candidate_only|baseline_only|changed)\)$/, '');
}
