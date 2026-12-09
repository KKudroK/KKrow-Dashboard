import type { ReactNode } from 'react';
import { Facts, href } from '../ui';
import { SkeletonText } from '../Skeleton';
import { shown, useApi, type ApiQuery } from './api';
import { FieldProofs, MemoryLocations, MemoryRecords, memoryPageSize, observation } from './MemoryEvidence';
import type { CaseSummary, FilterEvidence, MemoryPage, RouteParams, UrlParams } from './contracts';

function owner(row: FilterEvidence) {
  return row.host_pid == null ? 'Unknown owner' : [row.comm, 'PID ' + row.host_pid, row.fd != null && 'FD ' + row.fd].filter(Boolean).join(' / ');
}

function filterKey(row: FilterEvidence) {
  return JSON.stringify([row.node_id, row.socket_address, row.fd_row_id, row.process_key, row.fd]);
}

export default function PacketFilters({ query, params, link, activeCase, controls, page }: {
  query: ApiQuery<MemoryPage<FilterEvidence>>; params: UrlParams; activeCase: CaseSummary;
  link: (change: RouteParams) => string; controls: ReactNode; page: number;
}) {
  const preview = useApi<MemoryPage<FilterEvidence>>(query.loading ? '/memory/filters' : null, {
    node: params.node, process_id: params.process_id, pod_uid: params.pod_uid, limit: 1, offset: (page - 1) * memoryPageSize
  });
  return <MemoryRecords<FilterEvidence> english title="Packet filter attachments" detailTitle="Socket filter details"
    scopeKey={JSON.stringify([params.node, params.process_id, params.pod_uid])}
    detailLabels={['Owning process', 'Program instruction count', 'Observation state']}
    query={query} preview={preview.data} activeCase={activeCase} controls={controls} page={page}
    changePage={next => { location.hash = link({ page: next, filter_row: null }); }}
    identify={filterKey} selectedId={params.filter_row} select={row => link({ filter_row: filterKey(row) })}
    columns={[
      { label: 'Owning process', cell: owner }, { label: 'Socket family', cell: row => shown(row.family) },
      { label: 'Instruction count', cell: row => shown(row.program_length) }
    ]} empty="No sockets have an attached filter." render={(row, loading) => {
      const text = (value: ReactNode) => loading ? <SkeletonText>{value}</SkeletonText> : value;
      return <>
        <div className="memory-detail-title"><h3>{text(row.family || 'Socket')} <span>Packet filter</span></h3><small>{text(row.node_name)}</small></div>
        <Facts items={[
          ['Owning process', row.process_id ? <a className="text-link" href={href('workload', { process_id: row.process_id })}>{text(owner(row))}</a> : text(owner(row))],
          ['Program instruction count', text(shown(row.program_length))], ['Observation state', text(observation(row.status, true))]
        ]}/>
        <MemoryLocations english locations={[["Sockets", row.socket_address], ["Filter", row.filter_address], ["Program", row.program_address]]}/>
        <FieldProofs english fields={row.fields} loading={loading}/>
      </>;
    }}/>;
}
