import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { Database } from 'lucide-react';
import { Empty, PanelHead, Pending } from '../ui';
import { SkeletonFacts, SkeletonLine, SkeletonText, useSkeletonRowCount } from '../Skeleton';
import { PageNav, QueryState, shown, type ApiQuery } from './api';
import type { CaseRef, MemoryField, MemoryPage } from './contracts';

export const memoryPageSize = 8;

export function address(value?: string | null) {
  if (!value) return 'N/A';
  return /^[\da-f]+$/i.test(value) ? '0x' + value : value;
}

export function sameCase(result: CaseRef, active: CaseRef) {
  return result.case_id === active.case_id && result.run_id === active.run_id;
}

const states: Record<string, string> = {
  typed_private_data: '커널 자원 확인', file_observed: '파일 확인', ambiguous_fd: 'FD 소유 관계 미확정',
  observed: '관측됨', read: '읽음', unsupported: '해석 미지원', read_failed: '읽기 실패',
  partial: '일부 확인', unavailable: '근거 없음', not_captured: '미수집', missing_field: '필드 없음'
};
const englishStates: Record<string, string> = {
  typed_private_data: 'Kernel resource confirmed', file_observed: 'File observed', ambiguous_fd: 'Uncertain FD ownership',
  observed: 'Observed', read: 'Read', unsupported: 'Unsupported', read_failed: 'Read failed', partial: 'Partial',
  unavailable: 'Unavailable', not_captured: 'Not captured', missing_field: 'Missing field'
};
export function observation(value?: string | null, english = false) {
  if (english) return value ? englishStates[value] || value : 'Unknown';
  return value ? states[value] || value : '미확인';
}

export function MemoryLocations({ locations, english = false }: { english?: boolean; locations: ReadonlyArray<readonly [string, string | null | undefined]> }) {
  const available = locations.filter(([, value]) => value);
  if (!available.length) return null;
  return <details className="memory-proof">
    <summary><span>{english ? 'Memory locations' : '메모리 위치'}</span><span className="memory-proof-toggle" aria-hidden="true"/></summary>
    <div className="memory-proof-body"><dl>{available.map(([label, value]) =>
      <div key={label}><dt>{label}</dt><dd><code>{address(value)}</code></dd></div>)}</dl></div>
  </details>;
}

export function FieldProofs({ fields, english = false, loading = false }: { english?: boolean; fields: MemoryField[]; loading?: boolean }) {
  if (!fields.length) return <p className="memory-note">{english ? 'No fields recorded.' : '저장된 필드가 없습니다.'}</p>;
  return <section className="memory-section" aria-label={english ? 'Memory fields and bytes' : '메모리 필드와 바이트'}>
    <h3>{english ? 'Fields and raw bytes' : '필드와 원본 바이트'}</h3>
    {fields.map((field, index) => <details className="memory-proof" key={[field.type, field.member, field.address, index].join('/')}>
      <summary>
        <span><code>{loading ? <SkeletonText>{field.type}.{field.member}</SkeletonText> : <>{field.type}.{field.member}</>}</code>
          <small>{loading ? <SkeletonText>{field.value == null ? observation(field.status, english) : String(field.value)}</SkeletonText>
            : field.value == null ? observation(field.status, english) : String(field.value)}</small></span>
        <span className="memory-proof-toggle">{english ? 'Raw bytes' : '원본 바이트'}</span>
      </summary>
      <div className="memory-proof-body">
        <dl>
          <div><dt>{english ? 'Input' : '입력'}</dt><dd>{shown(field.input_id)}</dd></div>
          <div><dt>{english ? 'Read status' : '읽기 상태'}</dt><dd>{observation(field.status, english)}</dd></div>
          {field.bit_width != null && <div><dt>{english ? 'Field size' : '필드 크기'}</dt><dd>{field.bit_width}{english ? ' bits' : '비트'}</dd></div>}
          {field.address && <div><dt>{english ? 'Field address' : '필드 주소'}</dt><dd>{address(field.address)}</dd></div>}
          <div><dt>{english ? 'Raw bytes' : '원본 바이트'}</dt><dd><code>{field.bytes_hex?.match(/.{1,2}/g)?.join(' ') || (english ? 'No bytes recorded.' : '저장된 바이트가 없습니다.')}</code></dd></div>
        </dl>
        {field.spans.length > 0 && <ul className="memory-spans">{field.spans.map((span, i) => <li key={i}>
          {english ? 'File offset' : '파일 오프셋'} <b>{span.source_offset}</b> / {span.length} B
          {span.physical_address && <> / {english ? 'Physical address' : '물리 주소'} <code>{address(span.physical_address)}</code></>}
        </li>)}</ul>}
        {field.more_spans && <small>{english ? `Showing the first ${field.spans.length} spans.` : `앞의 ${field.spans.length}개 구간을 표시합니다.`}</small>}
      </div>
    </details>)}
  </section>;
}

export type MemoryColumn<T> = { label: string; cell: (row: T) => ReactNode };

export function MemoryRecords<T>({ title, sub, controls, query, preview, activeCase, page, changePage, columns,
  identify, selectedId, preferred, select, render, detailTitle, detailLabels, empty, english = false, showSource = true, scopeKey, previewTotal }: {
  title: string; sub?: string; controls?: ReactNode; query: ApiQuery<MemoryPage<T>>; preview?: MemoryPage<T>; activeCase: CaseRef;
  page: number; changePage: (page: number) => void; columns: MemoryColumn<T>[];
  identify: (row: T) => string; selectedId?: string; preferred?: (row: T) => boolean; select: (row: T) => string;
  english?: boolean; showSource?: boolean; render: (row: T, loading?: boolean) => ReactNode; detailTitle: string; empty: string;
  detailLabels: readonly string[]; scopeKey: string; previewTotal?: number;
}) {
  const data = query.data && sameCase(query.data, activeCase) ? query.data : undefined;
  const lastPage = useRef<{ key: string; data: MemoryPage<T> } | undefined>(undefined);
  useLayoutEffect(() => {
    if (data) lastPage.current = { key: scopeKey, data };
  }, [data, scopeKey]);
  const matchingPage = lastPage.current?.key === scopeKey && sameCase(lastPage.current.data, activeCase) ? lastPage.current.data : undefined;
  const knownPage = preview && sameCase(preview, activeCase) ? preview : matchingPage;
  const knownTotal = knownPage?.status === 'unavailable' ? 0 : knownPage?.total ?? previewTotal;
  const pendingCount = knownTotal === undefined ? undefined : Math.max(0, knownTotal - (page - 1) * memoryPageSize);
  const selected = selectedId === undefined ? (preferred && data?.items.find(preferred)) || data?.items[0]
    : data?.items.find(row => identify(row) === selectedId);
  const previewItems = knownTotal && knownPage?.status !== 'unavailable' && knownPage?.offset === (page - 1) * memoryPageSize ? knownPage.items : [];
  const previewRow = selectedId === undefined ? (preferred && previewItems.find(preferred)) || previewItems[0]
    : previewItems.find(row => identify(row) === selectedId);
  const tableRef = useRef<HTMLDivElement>(null);
  const skeletonCount = useSkeletonRowCount(tableRef, query.loading && !!pendingCount, previewItems.length);
  const headings = <thead><tr>{columns.map(column => <th scope="col" key={column.label}>{column.label}</th>)}</tr></thead>;
  const pending = query.loading && <>
    <Pending label={english ? 'Loading records' : '기록을 불러오는 중'}/>
    {pendingCount === 0 ? <Empty>{empty}</Empty> : !!pendingCount && <div className="network-records dashboard-scrollbar">
      <div ref={tableRef} className="table-wrap" role="region" aria-label={title}><table className="network-record-table">
        {headings}<tbody aria-hidden="true">{Array.from({ length: Math.min(pendingCount, memoryPageSize, skeletonCount) }, (_, index) =>
          <tr className="skeleton-table-row" key={index}>{columns.map(column => <td key={column.label}>
            {previewItems[index] ? <SkeletonText>{column.cell(previewItems[index])}</SkeletonText> : <SkeletonLine size="medium"/>}
          </td>)}</tr>)}</tbody>
      </table></div>
    </div>}
  </>;
  return <div className="network-evidence-grid memory-grid">
    <section className="panel" aria-busy={query.loading}>
      <PanelHead title={title} sub={sub} end={controls}/>
      <QueryState query={query} fallback={pending} language={english ? 'en' : 'ko'}>{result => {
        if (!data) return <Empty>{english ? 'These records belong to a different analysis.' : '다른 분석의 조회 결과입니다.'}</Empty>;
        if (result.status === 'unavailable') return <Empty>{english ? 'This data is unavailable in this database.' : '이 DB에서 조회할 수 없습니다.'}</Empty>;
        return <>
          {result.status === 'partial' && <p className="memory-note">{english ? 'Only part of the input was available.' : '일부 입력만 조회됨'}</p>}
          {result.items.length ? <div className="network-records dashboard-scrollbar"><div className="table-wrap" role="region" aria-label={title} tabIndex={0}>
            <table className="network-record-table">{headings}
              <tbody>{result.items.map(row => {
                const key = identify(row), active = row === selected;
                return <tr key={key} className={active ? 'network-selected' : undefined}>
                  {columns.map((column, i) => <td key={column.label}>{i === 0
                    ? <a href={select(row)} aria-current={active ? 'true' : undefined}>{column.cell(row)}</a> : column.cell(row)}</td>)}
                </tr>;
              })}</tbody>
            </table>
          </div></div> : <Empty>{empty}</Empty>}
          {result.total > result.limit && <PageNav dragSelector=".table-wrap, .panel-head" data={result} page={page} go={changePage}/>}
        </>;
      }}</QueryState>
      {showSource && <footer className="network-card-source"><Database size={15} aria-hidden="true"/>{activeCase.case_id} / analysis.db</footer>}
    </section>
    <section className="panel" aria-busy={query.loading}>
      <PanelHead title={detailTitle}/>
      {selected ? <div className="network-detail memory-detail dashboard-scrollbar" role="region" aria-label={detailTitle} tabIndex={0} key={identify(selected)}>{render(selected)}</div>
        : query.loading && previewRow ? <div className="network-detail memory-detail dashboard-scrollbar" inert aria-label={detailTitle}>
          <Pending label={english ? 'Loading record details' : '상세 근거를 불러오는 중'}/>{render(previewRow, true)}
        </div>
        : query.loading && pendingCount !== 0 ? !selectedId && !!pendingCount && <div className="network-detail memory-detail dashboard-scrollbar">
          <div className="memory-detail-title"><SkeletonLine size="medium"/></div>
          {detailLabels.length > 0 && <SkeletonFacts labels={detailLabels}/>}
        </div> : <Empty>{selectedId !== undefined && data ? (english ? 'The selected record is outside this scope.' : '이 범위에 선택한 기록이 없습니다.') : (english ? 'No record details available.' : '표시할 상세 기록이 없습니다.')}</Empty>}
    </section>
  </div>;
}
