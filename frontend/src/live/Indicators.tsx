import { ArrowRight } from 'lucide-react';
import { Empty, Facts, PanelHead, Title, go, href, type Fact } from '../ui';
import { OutcomeCounts } from '../IndicatorDetails';
import { pageSize, usePage, useApi, useScreenPreparation, QueryState, PageNav, shown, type LiveScreenProps } from './api';
import type { Indicator, IndicatorDetail, IndicatorPage, LookupStatus, RouteParams } from './contracts';
import FilterMenu from './FilterMenu';
import '../Indicators.css';
import '../IndicatorDetails.css';

const statuses: Record<LookupStatus, string> = {
  completed: '저장됨',
  not_started: '저장된 평판 없음'
};
const statusOptions = (Object.keys(statuses) as LookupStatus[]).map(id => ({ id, name: statuses[id] }));
const kinds: [Indicator['kind'], string][] = [['ip', 'IP'], ['domain', 'DOMAIN']];
const kindOptions = kinds.map(([id, name]) => ({ id, name }));
const kindLabel = (kind: Indicator['kind']) => kinds.find(([key]) => key === kind)?.[1] || kind;
type Link = (changes: RouteParams) => string;

function utc(value: string) {
  const [date, time] = value.split('T');
  return time ? date + ' ' + time.slice(0, 8) + ' UTC' : value;
}

function reputation(item: Indicator) {
  const stats = item.stats;
  if (stats && Object.keys(stats).length > 0) {
    const malicious = stats.malicious || 0;
    const suspicious = stats.suspicious || 0;
    const count = Object.values(stats).reduce((sum, value) => sum + value, 0);
    const outcomes: [number, number, number] = [malicious, suspicious, count - malicious - suspicious];
    const flags = [malicious > 0 && '악성 ' + malicious, suspicious > 0 && '의심 ' + suspicious].filter(Boolean);
    return { outcomes, text: flags.length ? flags.join(' / ') : '탐지 0건', tone: malicious ? 'amber' : suspicious ? 'purple' : 'blue' };
  }
  return { text: statuses[item.status], tone: 'muted' };
}

function TimeFacts({ item }: { item: Indicator }) {
  const times: Fact[] = [];
  if (item.vt_analyzed_at) times.push(['VT 마지막 분석', utc(item.vt_analyzed_at)]);
  if (item.looked_up_at) times.push(['평판 조회 시각', utc(item.looked_up_at)]);
  return times.length ? <div className="ioc-report-times"><Facts items={times}/></div> : null;
}

function Findings({ item, preview = false }: { item: IndicatorDetail; preview?: boolean }) {
  const records = preview ? item.evidence.slice(0, 4) : item.evidence;
  const className = preview ? 'indicators-findings' : 'ioc-finding-list';
  return <div className={className} role={preview ? undefined : 'region'} aria-label={preview ? undefined : '발견 위치'} tabIndex={preview ? undefined : 0}>
    {preview && <h3>발견 위치</h3>}
    {records.map(record => {
      const title = record.file_path || record.pod_uid || record.node_name || '관측 근거';
      const sourceId = shown(record.source_record_id ?? record.id);
      const meta = [record.source_table, record.node_name || record.node_id, record.host_pid == null ? null : 'PID ' + record.host_pid]
        .filter(Boolean).join(' / ');
      const to = record.network_evidence_id ? href('network', {
        view: 'evidence', tab: 'evidence', kind: record.kind === 'socket' ? 'all-sockets' : record.kind,
        node: record.node_id, group: record.kind === 'session' ? 'all' : undefined,
        row: JSON.stringify([record.node_id, record.source_record_id])
      }) : null;
      const content = <>
        {!preview && <span className="ioc-finding-id mono blue" title={sourceId}>{sourceId}</span>}
        <span><strong>{title}</strong><small>{meta}</small>{preview && <small>{sourceId}</small>}</span>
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
  return <div className="indicators-preview dashboard-scrollbar">
    <div className="indicators-preview-title">
      <small>{kindLabel(item.kind)} / 관측 근거 {item.evidence_count}개</small>
      <p className="mono">{item.value}</p>
    </div>
    <Findings item={item} preview/>
  </div>;
}

function DetailPage({ item, back }: { item: IndicatorDetail; back: string }) {
  const score = item.status === 'completed' ? reputation(item) : null;
  const attributes: Fact[] = [
    ['유형', kindLabel(item.kind)], ['지표 값', item.value], ['관측 근거', item.evidence_count]
  ];
  if (item.workload_count) attributes.push(['확인된 워크로드', item.workload_count]);
  return <div className="ioc-details live-ioc-details">
    <Title end={<a className="btn" href={back}>목록 보기</a>}>Indicator Details</Title>
    <section className="panel ioc-value-summary" aria-label="지표">
      <div><span className="blue mono">{kindLabel(item.kind)}</span><small>관측 근거 {item.evidence_count}개</small></div>
      <p className="mono">{item.value}</p>
    </section>
    <div className="ioc-details-grid">
      {score && <section className="panel ioc-report">
        <PanelHead title="VirusTotal 분석 결과"/>
        <div className="ioc-report-content">
          <p className={'ioc-report-status ' + score.tone}>{score.text}</p>
          {score.outcomes && <OutcomeCounts outcomes={score.outcomes}/>}
        </div>
        <TimeFacts item={item}/>
      </section>}
      <div className="ioc-details-side">
        <section className="panel"><PanelHead title="발견 위치"/><Findings item={item}/></section>
        <section className="panel">
          <PanelHead title="아티팩트 속성"/>
          <div className="ioc-attributes"><Facts items={attributes}/></div>
        </section>
      </div>
    </div>
  </div>;
}

export default function Indicators({ params, onPrepared }: LiveScreenProps) {
  const page = usePage(params);
  const full = Boolean(params.indicator_id && params.view === 'detail');
  const kind = kinds.find(([value]) => value === params.kind)?.[0];
  const status = statusOptions.find(option => option.id === params.status)?.id;
  const refreshMs = onPrepared ? 0 : 5000;
  const list = useApi<IndicatorPage>(full ? null : '/indicators', {
    view: 'list', kind, status, limit: pageSize, offset: (page - 1) * pageSize
  }, refreshMs);
  const id = params.indicator_id || list.data?.items[0]?.id;
  const detail = useApi<IndicatorDetail>(id ? '/indicators/' + encodeURIComponent(id) : null, {}, refreshMs);
  if (useScreenPreparation(onPrepared, list, detail)) return null;

  const link: Link = changes => href('indicators', {
    kind, status, page: page > 1 ? page : null, ...changes
  });
  const updateFilter = (changes: RouteParams) => go('indicators', { kind, status, ...changes });

  if (full) {
    return <QueryState query={detail}>{item => <DetailPage item={item}
      back={link({ indicator_id: item.id })}/>}</QueryState>;
  }

  return <div className="indicators-screen indicators-dashboard live-indicators live-screen">
    <Title>Indicators</Title>
    <div className="indicators-grid indicators-overview-grid">
      <section className="panel">
        <PanelHead title="관측 목록" end={<small>{list.data ? list.data.total.toLocaleString('ko-KR') + '개' : ''}</small>}/>
        <div className="indicators-active-filters">
          <FilterMenu name="유형" options={kindOptions} selected={kind} onChange={kind => updateFilter({ kind })}/>
          {(status || (list.data?.summary.stored_reports ?? 0) > 0) &&
            <FilterMenu name="평판" options={statusOptions} selected={status} onChange={status => updateFilter({ status })}/>}
        </div>
        <QueryState query={list}>{data => data.items.length ?
          <div className="indicators-list" role="region" aria-label="관측 지표 목록" tabIndex={0}>
            <div className="indicators-row indicators-column-head">
              <span>유형</span><span>지표</span><span>관측 근거</span><span>워크로드</span><span/>
            </div>
            {data.items.map(row => <a className="indicators-row indicators-select" key={row.id}
              aria-current={row.id === (detail.data?.id ?? id) ? 'true' : undefined}
              href={link({ indicator_id: row.id })}>
              <small className="indicator-kind">{kindLabel(row.kind)}</small>
              <span className="indicator-value"><b className="mono">{row.value}</b></span>
              <span className="indicator-observations"><span>관측 근거 </span>{row.evidence_count}개</span>
              <span className="indicator-workloads">{!!row.workload_count && <><span>워크로드 </span>{row.workload_count}개</>}</span>
              <ArrowRight size={16} aria-hidden="true"/>
            </a>)}
          </div> : <Empty>{kind || status ? '조건에 맞는 지표가 없습니다.' : '기록된 IP 또는 도메인 지표가 없습니다.'}</Empty>}
        </QueryState>
        {list.data && (list.data.total > list.data.limit || page > 1) &&
          <PageNav dragSelector=".indicators-list, .panel-head" page={page} data={list.data}
            go={next => go('indicators', { kind, status, page: next > 1 ? next : null })}/>}
      </section>
      <section className="panel">
        <PanelHead title="선택한 지표" end={detail.data && <a className="btn"
          href={link({ view: 'detail', indicator_id: detail.data.id })}>지표 상세 보기</a>}/>
        {!id && list.data && <Empty>지표를 선택하세요.</Empty>}
        <QueryState query={detail}>{item => <SelectedIndicator item={item}/>}</QueryState>
      </section>
    </div>
  </div>;
}
