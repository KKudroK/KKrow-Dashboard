type SavedControlCall = {
  id: string;
  method: string;
  status: 'complete' | 'partial';
  grpc_status?: number | null;
  exit_code?: number | null;
};

export function recoveredControlCalls(value: unknown): SavedControlCall[] {
  if (!Array.isArray(value)) return [];
  return value.filter((call): call is SavedControlCall => call && typeof call.id === 'string' &&
    typeof call.method === 'string' && /^\/runtime\.v1\.(?:RuntimeService|ImageService)\/[A-Za-z0-9_]+$/.test(call.method) &&
    (call.status === 'complete' || call.status === 'partial'));
}

export default function ControlCalls({ calls, selected }: { calls: unknown; selected?: string }) {
  const records = recoveredControlCalls(calls);
  if (!records.length) return null;
  return <details className="network-control-evidence" open={records.some(call => call.id === selected) || undefined}>
    <summary className="btn">복원된 요청 {records.length}건</summary>
    <ul>{records.map(call => <li key={call.id}>
      <strong>{call.method.split('/').at(-1)}</strong> / {call.status === 'complete' ? '완전 복원' : '부분 복원'}
      {typeof call.grpc_status === 'number' && <span> / gRPC 상태 {call.grpc_status}</span>}
      {typeof call.exit_code === 'number' && <span> / 종료 코드 {call.exit_code}</span>}
    </li>)}</ul>
  </details>;
}
