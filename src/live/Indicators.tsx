import React from 'react';
import { Empty, Facts, PanelHead, Title, go, href } from '../ui';
import { pageSize, usePage, useApi, QueryState, ResultList, RecordLink, shown } from './api';
import type { CaseSummary, IndicatorDetail, IndicatorPage, LookupStatus, RouteParams, UrlParams } from './contracts';
import '../Indicators.css';

const statuses: Record<LookupStatus, string> = {
  not_started: '미조회', pending: '대기', running: '조회 중', completed: '완료', retry_wait: '재시도 대기',
  rate_limited: '조회 한도', configuration_error: '설정 오류', failed: '실패', local_only: '로컬 전용', excluded: '제외'
};
const reports = { found: '보고서 있음', no_report: '보고서 없음' };
const statNames: Record<string, string> = {
  malicious: '악성', suspicious: '의심', harmless: '무해', undetected: '미탐',
  timeout: '시간 초과', failure: '실패', 'confirmed-timeout': '확인된 시간 초과', 'type-unsupported': '유형 미지원'
};

export default function Indicators({ params, activeCase }: { params: UrlParams; activeCase: CaseSummary }) {
  const page = usePage(params);
  const activity = params.view === 'activity';
  const list = useApi<IndicatorPage>('/indicators', { view: activity ? 'activity' : 'list', kind: params.kind,
    status: params.status, limit: pageSize, offset: (page - 1) * pageSize }, 5000);
  const detail = useApi<IndicatorDetail>(params.indicator_id && '/indicators/' + encodeURIComponent(params.indicator_id), {}, 5000);
  const link = (changes: RouteParams) => href('indicators', { ...params, ...changes });
  return <div className="indicators-screen live-screen">
    <Title sub={activeCase.features.reputation.available ? '저장된 IoC 후보와 평판' : '저장된 IoC 후보 / 평판 데이터 없음'}>Indicators</Title>
    <div className="live-actions live-tabs">
      <a className="btn" aria-current={!activity ? 'page' : undefined} href={link({ view: null, page: null })}>지표 목록</a>
      <a className="btn" aria-current={activity ? 'page' : undefined} href={link({ view: 'activity', page: null })}>조회 현황</a>
    </div>
    <div className="ioc-grid">
      <section className="panel">
        <PanelHead title={activity ? '조회 현황' : '관측된 지표'} end={<div className="live-actions">
          <label className="live-filter">유형<select value={params.kind || ''} onChange={e =>
            go('indicators', { ...params, kind: e.target.value, page: null, indicator_id: null })}>
            <option value="">전체</option><option value="ip">IP</option><option value="domain">도메인</option>
            <option value="sha256">SHA-256</option><option value="url">URL</option>
          </select></label>
          <label className="live-filter">상태<select value={params.status || ''} onChange={e =>
            go('indicators', { ...params, status: e.target.value, page: null, indicator_id: null })}>
            <option value="">전체</option>{Object.entries(statuses).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select></label>
        </div>}/>
        <QueryState query={list}>{data => <ResultList data={data} page={page}
          go={page => go('indicators', { ...params, page })}
          empty={data.feature?.available === false ?
            (activity ? '저장된 Worker 조회 현황을 사용할 수 없습니다.' : '이 분석 결과에 IoC 후보가 저장되지 않았습니다.') :
            '조건에 맞는 지표가 없습니다.'}
          render={row => {
            const id = 'job_id' in row ? row.indicator_id : row.id;
            const time = 'job_id' in row ? row.attempted_at || row.next_attempt_at : null;
            return <RecordLink key={'job_id' in row ? row.job_id : row.id} title={row.value}
              subtitle={[row.kind, time].filter(Boolean).join(' / ')}
              end={statuses[row.status]} current={id === params.indicator_id}
              to={link({ indicator_id: id })}/>;
          }}/>}</QueryState>
      </section>
      <section className="panel">
        <PanelHead title="지표 상세"/>
        {!params.indicator_id && <Empty>지표를 선택하세요.</Empty>}
        <QueryState query={detail}>{row => <div className="detail-body">
          <h3>{row.value}</h3>
          <Facts items={[
            ['유형', row.kind], ['조회 상태', statuses[row.status]],
            ['보고서', row.report_status ? reports[row.report_status] : '—'], ['VirusTotal 분석 시각', shown(row.vt_analyzed_at)],
            ['조회 시각', shown(row.looked_up_at)], ['발견 근거', row.evidence_count],
            ...Object.entries(row.stats || {}).map(([k, v]): [string, string] => [statNames[k] || k, shown(v)])
          ]}/>
          <h4>발견 위치</h4>
          <ul className="live-evidence-links">{row.evidence.map(record => <li key={record.id}>
            {record.network_evidence_id ?
              <a href={href('network', { tab: 'evidence', kind: record.kind, evidence_id: record.network_evidence_id })}>
                {record.kind} / {record.source_record_id}
              </a> :
              <strong>{record.file_path || shown(record.source_record_id)}</strong>}
            <small>{[record.node_name, record.pod_uid, record.host_pid == null ? null : 'PID ' + record.host_pid]
              .filter(Boolean).join(' / ')}</small>
          </li>)}</ul>
          {row.evidence_count > row.evidence.length && <p className="muted">발견 위치 {row.evidence.length}개를 표시했습니다.</p>}
        </div>}</QueryState>
      </section>
    </div>
  </div>;
}
