import { useMemo, useState } from 'react';
import { DirectedFlowCanvas, MobileFlowList, useMediaQuery } from './ProvenanceCanvas';

export type ProvenanceGraphNode = {
  id: string; kind: string; label: string; node_name: string; activity_count: number;
  pod_name?: string; runtime_family?: string; lifecycle?: string; memory_only?: boolean;
};
export type ProvenanceGraphEdge = {
  activity_id: number; source: string; target: string; verb: string; basis: string;
  temporal_state: string; subject_kind: string; subject_label: string; object_kind: string;
  object_label: string; data_preview: string; data_bytes: number | null; has_data: boolean;
  evidence_tables: string[]; evidence_count: number;
};

export default function V13Provenance({ rows, selected, select }: {
  rows: Record<string, unknown>[]; selected?: Record<string, unknown>; select: (row: Record<string, unknown>) => void;
}) {
  const compact = useMediaQuery('(max-width: 720px)');
  const [focus, setFocus] = useState<string | null>(null);
  const { nodes, edges } = useMemo(() => {
    const byId = new Map<string, ProvenanceGraphNode>();
    const edges = rows.map(row => {
      const endpoint = (side: 'subject' | 'object') => {
        const kind = String(row[side + '_kind']);
        const label = String(row[side + '_label']);
        const node = String((side === 'object' && row.dst_node_id) || row.node_id);
        const id = JSON.stringify([node, kind, row[side + '_id']]);
        const existing = byId.get(id);
        if (existing) existing.activity_count++;
        else byId.set(id, { id, kind, label, node_name: node, activity_count: 1 });
        return id;
      };
      const evidence = Array.isArray(row.evidence) ? row.evidence : [];
      return {
        activity_id: Number(row.activity_id), source: endpoint('subject'), target: endpoint('object'),
        verb: String(row.verb), basis: String(row.basis ?? ''), temporal_state: String(row.temporal_state),
        subject_kind: String(row.subject_kind), subject_label: String(row.subject_label),
        object_kind: String(row.object_kind), object_label: String(row.object_label),
        data_preview: String(row.data_preview ?? ''), data_bytes: typeof row.data_bytes === 'number' ? row.data_bytes : null,
        has_data: row.data_preview != null || row.data_buffer_id != null || Number(row.data_bytes) > 0,
        evidence_count: evidence.length, evidence_tables: [...new Set<string>(evidence.map(item => item.source_table))],
      };
    });
    return { nodes: [...byId.values()], edges };
  }, [rows]);
  const selectedId = selected ? Number(selected.activity_id) : null;
  const onSelectEdge = (edge: ProvenanceGraphEdge) => {
    const row = rows.find(item => item.activity_id === edge.activity_id);
    if (row) select(row);
  };
  const onFocusNode = (id: string | null) => {
    setFocus(id);
    const edge = edges.find(e => e.source === id || e.target === id);
    if (edge) onSelectEdge(edge);
  };
  return <div className="pg-screen">{compact ? <MobileFlowList edges={edges} selectedId={selectedId} onSelectEdge={onSelectEdge}/> :
    <DirectedFlowCanvas nodes={nodes} edges={edges} selectedId={selectedId} focusedNodeId={focus} onFocusNode={onFocusNode} onSelectEdge={onSelectEdge}/>}</div>;
}
