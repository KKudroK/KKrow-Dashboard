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

export function valueText(value: unknown): string | undefined {
  if (value == null || value === '') return;
  if (typeof value === 'object') return Array.isArray(value) ? value.map(valueText).filter(Boolean).join(', ') : JSON.stringify(value);
  return String(value);
}

export function comparisonItem(row: PodDiffRecord): string {
  const d = detail(row);
  switch (row.diff_category) {
    case 'process': return text(d.comm) ?? 'process';
    case 'drift': return text(d.path) ?? text(d.drift_kind) ?? 'file';
    case 'network': return 'TCP connection';
    case 'runtime_object': {
      const field = text(d.field_path);
      const type = text(d.type_name);
      if (field === 'value') {
        const values = [d.baseline_value, d.candidate_value].filter(value => value != null);
        const goLogPrefix = /^\d{4}\/\d{2}\/\d{2}[ \t]+\d{2}:\d{2}:\d{2}(?:\.\d+)?[ \t]+\S/;
        if (values.length && values.every(value => typeof value === 'string' && goLogPrefix.test(value))) return 'Log message';
      }
      return field ?? (type ? `${type} object` : 'object');
    }
    case 'goroutine': return 'Top functions';
    case 'secret': return text(d.key_or_label) ?? 'secret';
  }
  return differenceTitle(row);
}

export function comparisonValue(row: PodDiffRecord, which: 'baseline' | 'candidate'): string | null {
  const d = detail(row);
  const s = String(d.side ?? '');
  const present = s === 'changed' || (which === 'baseline' ? s === 'baseline_only' : s === 'candidate_only');
  if (!present) return null;
  if (s === 'changed') {
    const v = which === 'baseline' ? d.baseline_value : d.candidate_value;
    return valueText(v) ?? (which === 'baseline' ? 'Baseline value' : 'Comparison value');
  }
  switch (row.diff_category) {
    case 'process': return `${text(d.comm) ?? 'process'}${d.host_pid != null ? ` (PID ${d.host_pid})` : ''}`;
    case 'drift': return valueText(d.path) ?? 'file';
    case 'network': {
      const internal = fields(d.internal);
      const peer = fields(internal.peer);
      const name = valueText(peer.pod_name) || valueText(peer.pod_uid);
      const ep = valueText(internal.service_endpoint) || valueText(d.key)?.replace(/^\S+\s+/, '') || valueText(d.summary);
      return [name, ep].filter(Boolean).join('\n') || valueText(d.summary) || 'connection';
    }
    case 'runtime_object': {
      if (d.candidate_count != null || d.baseline_count != null) {
        const n = Math.abs(Number(d.candidate_count ?? 0) - Number(d.baseline_count ?? 0)) || 1;
        return `+${n} object`;
      }
      return valueText(which === 'baseline' ? d.baseline_value : d.candidate_value)
        ?? (which === 'baseline' ? 'Baseline value' : 'Comparison value');
    }
    case 'goroutine': {
      const funcs = which === 'baseline' ? d.baseline_only_funcs : d.candidate_only_funcs;
      const arr = Array.isArray(funcs) ? funcs : [];
      const cnt = which === 'baseline' ? d.baseline_count : d.candidate_count;
      return arr.length ? `+${arr.length} top func` : (cnt != null ? `${cnt} goroutines` : 'goroutines');
    }
    case 'secret': return valueText(d.secret_kind) || valueText(d.key_or_label) || 'secret';
  }
  return valueText(row.summary) ?? null;
}

export function hasDifferentValues(row: PodDiffRecord): boolean {
  const info = detail(row);
  if (info.side === 'baseline_only' || info.side === 'candidate_only') return true;
  if (info.side !== 'changed') return false;
  const baseline = valueText(info.baseline_value);
  const candidate = valueText(info.candidate_value);
  return baseline !== undefined && candidate !== undefined && baseline !== candidate;
}

export function comparisonRows(rows: readonly PodDiffRecord[], differentOnly: boolean) {
  return rows.filter(row => {
    if (row.diff_category === 'runtime_object') {
      const { type_name, field_path, baseline_count, candidate_count } = detail(row);
      const byteSlice = type_name === '[]uint8' || type_name === '[]byte';
      if (byteSlice && !text(field_path) && (baseline_count != null || candidate_count != null)) return false;
    }
    return !differentOnly || hasDifferentValues(row);
  });
}

export const notObservedLabel = 'Not observed';

function normalizeSearch(value: string) {
  return value.normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase();
}

export function matchingDifferences(rows: readonly PodDiffRecord[], category?: string, side?: string, search = '') {
  const needle = normalizeSearch(search);
  const matches = (value: string) => normalizeSearch(value).includes(needle);
  return rows.filter(row => {
    if ((category && category !== row.diff_category) || (side && side !== detail(row).side)) return false;
    return !needle || matches(comparisonItem(row)) ||
      matches(comparisonValue(row, 'baseline') ?? notObservedLabel) ||
      matches(comparisonValue(row, 'candidate') ?? notObservedLabel);
  });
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
