import React from 'react';
import { ArrowRight } from 'lucide-react';
import { Empty, Facts, Metrics, PanelHead, Title, go, href } from '../ui';
import { EngineBar, OutcomeCounts } from '../IndicatorDetails';
import { pageSize, usePage, useApi, useScreenPreparation, QueryState, PageNav, shown, type LiveScreenProps } from './api';
import type { Indicator, IndicatorDetail, IndicatorPage, LookupStatus, RouteParams } from './contracts';
import FilterMenu from './FilterMenu';
import '../Indicators.css';
import '../IndicatorDetails.css';

const statuses: Record<LookupStatus, string> = { not_stored: '평판 미저장', completed: '평판 저장됨' };
const kinds: [Indicator['kind'], string][] = [['ip', 'IP'], ['domain', 'DOMAIN']];
const kindOptions = kinds.map(([id, name]) => ({ id, name }));
const kindLabel = (kind: Indicator['kind']) => kinds.find(([key]) => key === kind)?.[1] || kind;
type Link = (changes: RouteParams) => string;

function utc(value?: string | null) {
  if (!value) return '—';
  const [date, time] = value.split('T');
  return time ? date.slice(5).replace('-', '.') + ' ' + time.slice(0, 5) + ' UTC' : value;
}

function reputation(item: Indicator) {
  const stats = item.stats;
  if (item.report_status === 'found' && stats && Object.keys(stats).length > 0) {
    const malicious = stats.malicious || 0;
    const suspicious = stats.suspicious || 0;
    const count = Object.values(stats).reduce((sum, value) => sum + value, 0);
    const outcomes: [number, number, number] = [malicious, suspicious, count - malicious - suspicious];
    const hasDetectionCounts = stats.malicious != null && stats.suspicious != null;
    const flags = [malicious > 0 && '악성 ' + malicious, suspicious > 0 && '의심 ' + suspicious].filter(Boolean);
    return { outcomes, count, text: flags.length ? flags.join(' / ') : hasDetectionCounts ? '탐지 0건' : '탐지 집계 일부', tone: malicious ? 'amber' : suspicious ? 'purple' : 'blue' };
  }
  return { text: item.report_status === 'found' ? '보고서 있음' : statuses[item.status], tone: 'muted' };
}

function TimeFacts({ item }: { item: Indicator }) {
  return <Facts items={[[ 'VT 마지막 분석', utc(item.vt_analyzed_at) ], [ 'rrudrok 조회 시각', utc(item.looked_up_at) ]]}/>;
}

function Findings({ item, preview = false }: { item: IndicatorDetail; preview?: boolean }) {
  const records = preview ? item.evidence.slice(0, 4) : item.evidence;
  const className = preview ? 'indicators-findings' : 'ioc-finding-list';
  return <div className={className} role={preview ? undefined : 'region'} aria-label={preview ? undefined : '발견 위치'} tabIndex={preview ? undefined : 0}>
    {preview && <h3>발견 위치</h3>}
    {records.map(record => {
      const title = record.file_path || record.pod_uid || record.node_name || '관측 근거';
      const sourceId = shown(record.source_record_id ?? record.id);
      const meta = [record.kind, record.node_name, record.host_pid == null ? null : 'PID ' + record.host_pid]
        .filter(Boolean).join(' / ');
      const to = record.network_evidence_id ? href('network', {
        tab: 'evidence', kind: record.kind === 'socket' ? 'all-sockets' : record.kind,
        node: record.node_id, group: record.kind === 'session' ? 'all' : undefined,
        row: JSON.stringify([record.node_id, record.source_record_id])
      }) : null;
      const content = <>
        {!preview && <span className="ioc-finding-id mono blue" title={sourceId}>{sourceId}</span>}
        <span><strong>{title}</strong><small>{meta}</small></span>
        {to && <ArrowRight size={16} aria-hidden="true"/>}
      </>;
      return to ? <a className={preview ? 'indicators-finding' : undefined} key={record.id} href={to}>{content}</a>
        : <div className={preview ? 'indicators-finding live-finding-card' : 'live-finding-card'} key={record.id}>{content}</div>;
    })}
    {!records.length && <Empty>저장된 발견 위치가 없습니다.</Empty>}
    {item.evidence_count > records.length && <small>발견 위치 {records.length}개 / 전체 {item.evidence_count}개</small>}
  </div>;
}

function SelectedIndicator({ item }: { item: IndicatorDetail }) {
  const score = reputation(item);
  return <div className="indicators-preview dashboard-scrollbar">
    <div className="indicators-preview-title">
      <small>{kindLabel(item.kind)} / 관측 근거 {item.evidence_count}개</small>
      <p className="mono">{item.value}</p>
    </div>
    <div className="indicators-score">
      <div><small>VirusTotal</small>{score.count != null && <small>엔진 {score.count}개</small>}</div>
      <strong className={score.tone}>{score.text}</strong>
      {score.outcomes && <EngineBar outcomes={score.outcomes}/>}
    </div>
    <TimeFacts item={item}/>
    <Findings item={item} preview/>
  </div>;
}

function DetailPage({ item, back }: { item: IndicatorDetail; back: string }) {
  const score = reputation(item);
  return <div className="ioc-details">
    <Title end={<a className="btn" href={back}>목록 보기</a>}>Indicator Details</Title>
    <section className="panel ioc-value-summary" aria-label="지표">
      <div><span className="blue mono">{kindLabel(item.kind)}</span><small>관측 근거 {item.evidence_count}개</small></div>
      <p className="mono">{item.value}</p>
    </section>
    <div className="ioc-details-grid">
      <section className="panel ioc-report">
        <PanelHead title="VirusTotal 분석 결과"/>
        <div className="ioc-report-content">
          <p className={'ioc-report-status ' + score.tone}>{score.text}</p>
          {score.outcomes && <OutcomeCounts outcomes={score.outcomes}/>}
        </div>
        <div className="ioc-report-times"><TimeFacts item={item}/></div>
      </section>
      <div className="ioc-details-side">
        <section className="panel"><PanelHead title="발견 위치"/><Findings item={item}/></section>
        <section className="panel">
          <PanelHead title="아티팩트 속성"/>
          <div className="ioc-attributes"><Facts items={[
            ['유형', kindLabel(item.kind)], ['지표 값', item.value], ['관측 근거', item.evidence_count],
            ['확인된 워크로드', shown(item.workload_count)], ['평판 상태', statuses[item.status]]
          ]}/></div>
        </section>
      </div>
    </div>
  </div>;
}

export default function Indicators({ params, onPrepared }: LiveScreenProps) {
  const page = usePage(params);
  const reports = params.view === 'reports' || params.view === 'activity';
  const full = Boolean(params.indicator_id && params.view === 'detail');
  const status = Object.hasOwn(statuses, params.status ?? '') ? params.status as LookupStatus : undefined;
  const kind = kinds.find(([value]) => value === params.kind)?.[0];
  const filtered = Boolean(kind || status);
  const refreshMs = onPrepared ? 0 : 5000;
  const list = useApi<IndicatorPage>(full ? null : '/indicators', {
    view: reports ? 'reports' : 'list', kind, status, limit: pageSize, offset: (page - 1) * pageSize
  }, refreshMs);
  const totals = useApi<IndicatorPage>(!full && filtered ? '/indicators' : null, { limit: 1 }, refreshMs);
  const summary = list.data?.summary ?? totals.data?.summary;
  const indicators = list.data?.items ?? [];
  const id = params.indicator_id || indicators[0]?.id;
  const detail = useApi<IndicatorDetail>(id ? '/indicators/' + encodeURIComponent(id) : null, {}, refreshMs);
  if (useScreenPreparation(onPrepared, list, totals, detail)) return null;
  const link: Link = changes => href('indicators', { ...params, ...changes });
  if (full) {
    const back = link({ view: ['reports', 'activity'].includes(params.from ?? '') ? 'reports' : null, from: null });
    return <QueryState query={detail}>{item => <DetailPage item={item} back={back}/>}</QueryState>;
  }
  const detailLink = link({ view: 'detail', from: reports ? 'reports' : null, indicator_id: id });
  const updateFilter = (changes: RouteParams) => go('indicators', { ...params, ...changes, page: null, indicator_id: null });
  const availableStatuses = list.data?.available_statuses ?? [];
  const statusOptions = (Object.keys(statuses) as LookupStatus[]).filter(k => k === status || availableStatuses.includes(k));
  const filters = <div className="live-actions live-indicator-filters">
    <FilterMenu name="유형" options={kindOptions} selected={kind} onChange={kind => updateFilter({ kind, status: null })}/>
    {(status || statusOptions.length > 1) && <FilterMenu name="상태" options={statusOptions.map(id => ({ id, name: statuses[id] }))}
      selected={status} onChange={status => updateFilter({ status })}/>}
  </div>;
  const pager = list.data && list.data.total > list.data.limit && <PageNav dragSelector=".indicators-list, .panel-head" page={page} data={list.data}
    go={next => go('indicators', { ...params, page: next, indicator_id: null })}/>;
  const feature = list.data?.feature;
  const workloadAvailable = indicators.some(row => row.workload_count != null);
  return <div className="indicators-screen indicators-dashboard live-screen">
    <Title>Indicators</Title>
    <nav className="tabs" aria-label="지표 목록">
      <a href={href('indicators')} aria-current={!reports ? 'page' : undefined}>관측 지표</a>
      <a href={href('indicators', { view: 'reports' })} aria-current={reports ? 'page' : undefined}>저장된 평판</a>
    </nav>
    <Metrics items={[
      ['전체 관측 지표', shown(summary?.observed)],
      ['저장된 평판', shown(feature?.available ? summary?.reports : null)],
      ['악성 또는 의심 지표', shown(feature?.available ? summary?.flagged : null)]
    ]}/>
    {feature && !feature.available && <p role="status">{feature.reason === 'reputation_schema_mismatch'
      ? 'ioc_reputation의 열 구성이 현재 GUI의 읽기 형식과 다릅니다.'
      : '이 분석 DB에는 rrudrok이 저장한 VirusTotal 평판 테이블이 없습니다.'}</p>}
    <div className="indicators-grid indicators-overview-grid">
      <section className="panel">
        <PanelHead title={reports ? '저장된 평판' : '관측 지표'} end={<small>{list.data ? list.data.total + '개' : ''}</small>}/>
        <div className="indicators-active-filters">{filters}</div>
        <QueryState query={list}>{() => <div className="indicators-list" role="region" aria-label={reports ? '저장된 평판 목록' : '관측 지표 목록'} tabIndex={0}>
          <div className="indicators-row indicators-column-head"><span>유형</span><span>지표</span><span>VirusTotal</span>
            <span>{workloadAvailable ? '워크로드' : '관측 근거'}</span><span/>
          </div>
          {indicators.map(row => {
            const score = reputation(row);
            return <a className="indicators-row indicators-select" key={row.id} aria-current={row.id === id ? 'true' : undefined}
              href={link({ indicator_id: row.id })}>
              <small className="mono">{kindLabel(row.kind)}</small>
              <span><b className="mono" title={row.value}>{row.value}</b><small>관측 근거 {row.evidence_count}개</small></span>
              <span className="indicators-row-status">
                {(row.stats?.malicious ?? 0) > 0 && <i className="dot amber" aria-hidden="true"/>}{score.text}
              </span>
              <span className="mono">{workloadAvailable ? shown(row.workload_count) : row.evidence_count}</span>
              <ArrowRight size={16} aria-hidden="true"/>
            </a>;
          })}
          {!indicators.length && <Empty>{reports && !filtered ? '저장된 VirusTotal 평판이 없습니다.' : '조건에 맞는 지표가 없습니다.'}</Empty>}
        </div>}</QueryState>
        {pager}
        <footer className="indicators-footer"><small>데이터 출처</small><span>analysis.db</span></footer>
      </section>
      <section className="panel">
        <PanelHead title="선택한 지표" end={id && <a className="btn" href={detailLink}>지표 상세 보기</a>}/>
        {!id && !list.loading && <Empty>지표를 선택하세요.</Empty>}
        <QueryState query={detail}>{item => <SelectedIndicator item={item}/>}</QueryState>
      </section>
    </div>
  </div>;
}
