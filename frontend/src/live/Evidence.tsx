import { useState, type ReactNode } from 'react';
import { Empty, Metrics, PanelHead, Title, go, href } from '../ui';
import { LoadingRows } from '../Skeleton';
import { PageNav, QueryState, shown, useApi, usePage, type LiveScreenProps } from './api';
import NodeFilter from './NodeFilter';
import type { Page, UrlParams } from './contracts';
import './Evidence.css';

type SharedKey = { id: string; fingerprint: string; sighting_count: number; cross_node: boolean };
type Holder = { node: string; namespace: string | null; pod: string | null; pid: number | null;
  process: string | null; sighting_count: number };
type Holders = Page<Holder> & { counts: { nodes: number; pods: number; processes: number; sightings: number } };
type FileRecord = { file_id: string; node_id: string; path: string | null; fs_type: string | null;
  size_bytes: number | null; cached_bytes: number; status: string; unlinked: boolean };

const limit = 20;
const number = (value: number) => value.toLocaleString('ko-KR');
const bytes = (value: number | null) => value === null ? '—' : `${number(value)} B`;

function EvidenceTable({ headings, children }: { headings: string[]; children: ReactNode }) {
  return <div className="table-wrap evidence-table"><table>
    <thead><tr>{headings.map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
    <tbody>{children}</tbody>
  </table></div>;
}

function KeyHolders({ id, params }: { id: string; params: UrlParams }) {
  const page = usePage({page: params.holder_page});
  const query = useApi<Holders>(`/evidence/shared-keys/${encodeURIComponent(id)}`, { limit, offset: (page-1)*limit });
  return <section className="panel evidence-holders" aria-label="공유키 관측 위치">
    <PanelHead title="키가 관측된 위치"/>
    <QueryState query={query} fallback={<LoadingRows/>}>{data => <>
      <Metrics items={[
        ['노드', number(data.counts.nodes)], ['Pod', number(data.counts.pods)],
        ['프로세스', number(data.counts.processes)], ['전체 관측', number(data.counts.sightings)],
      ]}/>
      {data.items.length ? <EvidenceTable headings={['노드', 'Namespace', 'Pod', '프로세스', 'PID', '관측 수']}>
        {data.items.map((row, index) => <tr key={data.offset+index}>
          <td>{row.node}</td><td>{shown(row.namespace)}</td><td>{shown(row.pod)}</td>
          <td>{shown(row.process)}</td><td>{shown(row.pid)}</td><td>{number(row.sighting_count)}</td>
        </tr>)}
      </EvidenceTable> : <Empty>저장된 관측 위치가 없습니다.</Empty>}
      <PageNav page={page} data={data} go={holder_page => go('evidence', { ...params, holder_page, key: id })}
        dragSelector=".evidence-table, .panel-head"/>
    </>}</QueryState>
  </section>;
}

function SharedKeys({ params }: { params: UrlParams }) {
  const page = usePage(params);
  const query = useApi<Page<SharedKey>>('/evidence/shared-keys', { limit, offset: (page-1)*limit });
  return <QueryState query={query} fallback={<LoadingRows/>}>{data => {
    const selected = data.items.find(item => item.id === params.key) ?? data.items[0];
    return <>
      <section className="panel">
        <PanelHead title="Pod 간 공유 대칭키" sub={`${number(data.total)}개`}/>
        {data.items.length ? <EvidenceTable headings={['키 지문 (SHA-256 앞자리)', '관측 수', '여러 노드에 관측']}>
          {data.items.map(item => <tr key={item.id}>
            <td><a className="evidence-key" href={href('evidence', { ...params, key: item.id, holder_page: null })}
              aria-current={item === selected ? 'true' : undefined}>{shown(item.fingerprint)}</a></td>
            <td>{number(item.sighting_count)}</td><td>{shown(item.cross_node)}</td>
          </tr>)}
        </EvidenceTable> : <Empty>여러 Pod에서 관측된 대칭키가 없습니다.</Empty>}
        <PageNav page={page} data={data} go={page => go('evidence', { page })} dragSelector=".evidence-table, .panel-head"/>
      </section>
      {selected && <KeyHolders id={selected.id} params={params}/>}
    </>;
  }}</QueryState>;
}

function FileSearch({ params, nodes }: { params: UrlParams; nodes: LiveScreenProps['activeCase']['nodes'] }) {
  const [draft, setDraft] = useState(params.q ?? '');
  return <div className="evidence-filters v13-toolbar">
    <NodeFilter nodes={nodes} selected={params.node} onChange={node => go('evidence', { tab: 'files', q: params.q, node })}/>
    <form onSubmit={event => {
      event.preventDefault();
      go('evidence', { tab: 'files', node: params.node, q: draft.trim() });
    }}>
      <input type="search" aria-label="파일 경로 검색" placeholder="파일명 또는 경로" value={draft}
        onChange={event => setDraft(event.target.value)}/>
      <button type="submit" className="btn primary">검색</button>
      {params.q && <a className="btn" href={href('evidence', { tab: 'files', node: params.node })}>초기화</a>}
    </form>
  </div>;
}

function Files({ params, activeCase }: LiveScreenProps) {
  const page = usePage(params);
  const query = useApi<Page<FileRecord>>('/evidence/files', { node: params.node, search: params.q, limit, offset: (page-1)*limit });
  return <section className="panel">
    <PanelHead title="파일 메타데이터" sub="파일 크기와 캐시에서 복구된 바이트를 각각 표시합니다."/>
    <FileSearch key={params.q ?? ''} params={params} nodes={activeCase.nodes}/>
    <QueryState query={query} fallback={<LoadingRows/>}>{data => <>
      <p className="evidence-count" role="status">{number(data.total)}건</p>
      {data.items.length ? <EvidenceTable headings={['경로', '노드', '파일시스템', '파일 크기', '복구된 바이트', '상태']}>
        {data.items.map(file => <tr key={`${file.node_id}:${file.file_id}`}>
          <td className="evidence-path">{shown(file.path)}</td>
          <td>{activeCase.nodes.find(node => node.id === file.node_id)?.name ?? file.node_id}</td>
          <td>{shown(file.fs_type)}</td><td>{bytes(file.size_bytes)}</td><td>{bytes(file.cached_bytes)}</td>
          <td>{file.unlinked ? '연결 해제' : shown(file.status)}</td>
        </tr>)}
      </EvidenceTable> : <Empty>조건에 맞는 파일 메타데이터가 없습니다.</Empty>}
      <PageNav page={page} data={data} go={page => go('evidence', { ...params, page })} dragSelector=".evidence-table, .panel-head"/>
    </>}</QueryState>
  </section>;
}

export default function Evidence(props: LiveScreenProps) {
  const files = props.params.tab === 'files';
  return <div className="live-screen evidence-screen">
    <Title>Evidence</Title>
    <nav className="tabs" aria-label="증거 유형">
      <a href={href('evidence')} aria-current={!files ? 'page' : undefined}>공유키 관측</a>
      <a href={href('evidence', {tab: 'files'})} aria-current={files ? 'page' : undefined}>파일 메타데이터</a>
    </nav>
    {files ? <Files {...props}/> : <SharedKeys params={props.params}/>}
  </div>;
}
