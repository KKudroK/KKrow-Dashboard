import type { ReactNode } from 'react';
import { Facts, href } from '../ui';
import { shown, type ApiQuery } from './api';
import { address, FieldProofs, MemoryRecords, observation } from './MemoryEvidence';
import type { CaseSummary, FilterEvidence, MemoryPage, RouteParams, UrlParams } from './contracts';

function owner(row: FilterEvidence) {
  return row.host_pid == null ? '소유자 미확인' : [row.comm, 'PID ' + row.host_pid, row.fd != null && 'FD ' + row.fd].filter(Boolean).join(' · ');
}

function filterKey(row: FilterEvidence) {
  return JSON.stringify([row.node_id, row.socket_address, row.fd_row_id, row.process_key, row.fd]);
}

export default function PacketFilters({ query, params, link, activeCase, controls, page }: {
  query: ApiQuery<MemoryPage<FilterEvidence>>; params: UrlParams; activeCase: CaseSummary;
  link: (change: RouteParams) => string; controls: ReactNode; page: number;
}) {
  return <MemoryRecords<FilterEvidence> title="패킷 필터 연결" sub="소켓에 연결된 프로그램과 커널 메모리 근거" detailTitle="소켓 필터 상세"
    query={query} activeCase={activeCase} controls={controls} page={page}
    changePage={next => { location.hash = link({ page: next, filter_row: null }); }}
    identify={filterKey} selectedId={params.filter_row} select={row => link({ filter_row: filterKey(row) })}
    columns={[
      { label: '소켓 주소', cell: row => address(row.socket_address) }, { label: '종류', cell: row => shown(row.family) },
      { label: '소유 프로세스', cell: owner }, { label: '명령어 수', cell: row => shown(row.program_length) }
    ]} empty="이 범위에서 필터가 연결된 소켓을 찾지 못했습니다." render={row => <>
      <div className="memory-detail-title"><h3>{row.family || '소켓'} <span>패킷 필터</span></h3><small>{row.node_name}</small></div>
      <Facts items={[
        ['소유 프로세스', row.process_id ? <a className="text-link" href={href('workload', { process_id: row.process_id })}>{owner(row)}</a> : owner(row)],
        ['소켓 주소', address(row.socket_address)], ['필터 주소', address(row.filter_address)], ['프로그램 주소', address(row.program_address)],
        ['프로그램 명령어 수', shown(row.program_length)], ['관측 상태', observation(row.status)]
      ]}/>
      <FieldProofs fields={row.fields}/>
    </>}/>;
}
