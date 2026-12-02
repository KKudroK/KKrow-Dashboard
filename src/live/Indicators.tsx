import React from 'react';
import { ArrowRight, ScanLine } from 'lucide-react';
import { Empty, Facts, Metrics, PanelHead, Title, go, href } from '../ui';
import { EngineBar, OutcomeCounts } from '../indicator_outcomes';
import { pageSize, usePage, useApi, useScreenPreparation, QueryState, PageNav, shown, type LiveScreenProps } from './api';
import type { Indicator, IndicatorActivity, IndicatorDetail, IndicatorPage, LookupStatus, RouteParams } from './contracts';
import FilterMenu from './FilterMenu';
import HelpTip from './HelpTip';
import VirusTotalSettings from './VirusTotalSettings';
import '../Indicators.css';
import '../IndicatorDetails.css';

const statuses: Record<LookupStatus, string> = {
  not_started: '미조회', pending: '대기', running: '조회 중', completed: '완료', retry_wait: '재시도 대기',
  rate_limited: '조회 한도', configuration_error: '설정 오류', failed: '실패', local_only: '로컬 전용', excluded: '제외'
};
const indicatorStatuses: LookupStatus[] = ['not_started', 'completed', 'local_only', 'excluded'];
const activityStatuses: LookupStatus[] = ['pending', 'running', 'completed', 'retry_wait', 'rate_limited', 'configuration_error', 'failed'];
const kinds: [Indicator['kind'], string][] = [['ip', 'IP'], ['domain', 'DOMAIN'], ['sha256', 'SHA-256'], ['url', 'URL']];
const kindOptions = kinds.map(([id, name]) => ({ id, name }));
const kindLabel = (kind: Indicator['kind']) => kinds.find(([key]) => key === kind)?.[1] || kind;
type Link = (changes: RouteParams) => string;

function shortValue(item: Pick<Indicator, 'kind' | 'value'>) {
  return item.kind === 'sha256' && item.value.length > 20 ? item.value.slice(0, 8) + '…' + item.value.slice(-8) : item.value;
}

function breakableValue(item: Pick<Indicator, 'kind' | 'value'>, compact = false): React.ReactNode {
  if (item.kind === 'sha256') {
    if (compact) return shortValue(item);
    return <>{item.value.slice(0, 32)}<wbr/>{item.value.slice(32)}</>;
  }
  const text = compact ? shortValue(item) : item.value;
  if (item.kind === 'domain' && text.includes('.')) {
    const parts = text.split('.');
    return parts.map((part, idx) => (
      <React.Fragment key={idx}>
        {part}
        {idx < parts.length - 1 && <>.</>}
        {idx < parts.length - 1 && <wbr/>}
      </React.Fragment>
    ));
  }
  return text;
}

function utc(value?: string | null) {
  if (!value) return '—';
  if (!/(?:Z|[+-]\d{2}:\d{2})$/i.test(value)) return value;
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return value;
  const iso = new Date(timestamp).toISOString();
  return iso.slice(5, 10).replace('-', '.') + ' ' + iso.slice(11, 16) + ' UTC';
}

function hashCoverage(value?: string | null) {
  if (value === 'complete') return '전체 파일 해시';
  if (value === 'partial') return '부분 복원 데이터 해시';
  return '확인 불가';
}

function reputation(item: Indicator) {
  const stats = item.stats;
  if (item.report_status === 'found' && stats && Object.keys(stats).length > 0) {
    const malicious = stats.malicious || 0;
    const suspicious = stats.suspicious || 0;
    const count = Object.values(stats).reduce((sum, value) => sum + value, 0);
    const outcomes: [number, number, number] = [malicious, suspicious, count - malicious - suspicious];
    const flags = [malicious > 0 && '악성 ' + malicious, suspicious > 0 && '의심 ' + suspicious].filter(Boolean);
    return { outcomes, count, text: flags.length ? flags.join(' / ') : '탐지 0건', tone: malicious ? 'amber' : suspicious ? 'purple' : 'blue' };
  }
  return { text: item.report_status === 'no_report' ? '보고서 없음' : item.report_status === 'found' ? '보고서 있음' : statuses[item.status], tone: 'muted' };
}

function TimeFacts({ item }: { item: Indicator }) {
  return <Facts items={[[ 'VT 마지막 분석', utc(item.vt_analyzed_at) ], [ '자동 조회 시각', utc(item.looked_up_at) ]]}/>;
}

function Findings({ item, link, preview = false }: { item: IndicatorDetail; link: Link; preview?: boolean }) {
  const records = preview ? item.evidence.slice(0, 4) : item.evidence;
  const className = preview ? 'indicators-findings' : 'ioc-finding-list live-ioc-finding-list';
  return <div className={className}>
    {preview && <h3>관측 위치</h3>}
    {records.map(record => {
      const title = record.file_path || record.pod_name || record.pod_uid || record.node_name || '관측 근거';
      const meta = [record.kind, record.node_name, record.host_pid == null ? null : 'PID ' + record.host_pid]
        .filter(Boolean).join(' / ');
      const to = record.network_evidence_id ? href('network', {
        tab: 'evidence', kind: record.kind, evidence_id: record.network_evidence_id
      }) : record.file_path ? link({ view: 'file', indicator_id: item.id, finding_id: record.id }) : null;
      const content = <>
        <span><strong>{title}</strong><small>{meta}</small></span>
        {to && <ArrowRight size={16} aria-hidden="true"/>}
      </>;
      return to ? <a className={preview ? 'indicators-finding' : undefined} key={record.id} href={to}>{content}</a>
        : <div className={preview ? 'indicators-finding live-finding-card' : 'live-finding-card'} key={record.id}>{content}</div>;
    })}
    {!records.length && <Empty>저장된 관측 위치가 없습니다.</Empty>}
    {item.evidence_count > records.length && <small>관측 위치 {records.length}개 / 전체 {item.evidence_count}개</small>}
  </div>;
}

function SelectedIndicator({ item, link }: { item: IndicatorDetail; link: Link }) {
  const score = reputation(item);
  return <div className="indicators-preview">
    <div className="indicators-preview-title">
      <small>{kindLabel(item.kind)} / 관측 근거 {item.evidence_count.toLocaleString('ko-KR')}개</small>
      <p className={'mono' + (item.kind === 'sha256' ? ' indicators-hash' : '')}>
        {breakableValue(item)}
      </p>
    </div>
    <div className="indicators-score">
      <div><small>VirusTotal</small>{score.count != null && <small>엔진 {score.count}개</small>}</div>
      <strong className={score.tone}>{score.text}</strong>
      {score.outcomes && <EngineBar outcomes={score.outcomes}/>}
    </div>
    <TimeFacts item={item}/>
    <Findings item={item} link={link} preview/>
  </div>;
}

function DetailPage({ item, link, back }: { item: IndicatorDetail; link: Link; back: string }) {
  const score = reputation(item);
  return <div className="ioc-details">
    <Title end={<a className="btn" href={back}>목록 보기</a>}>Indicator Details</Title>
    <section className="panel ioc-value-summary" aria-label="지표">
      <div><span className="blue mono">{kindLabel(item.kind)}</span><small>관측 근거 {item.evidence_count}개</small></div>
      <p className={'mono' + (item.kind === 'sha256' ? ' ioc-summary-hash' : '')}>{item.value}</p>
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
        <section className="panel"><PanelHead title="관측 위치"/><Findings item={item} link={link}/></section>
        <section className="panel">
          <PanelHead title="지표 속성"/>
          <div className="ioc-attributes"><Facts items={[
            ['유형', kindLabel(item.kind)], ['지표 값', item.value], ['관측 근거', item.evidence_count],
            ['확인된 워크로드', shown(item.workload_count)], ['조회 상태', statuses[item.status]]
          ]}/></div>
        </section>
      </div>
    </div>
  </div>;
}

function FilePage({ item, finding, back }: { item: IndicatorDetail; finding?: string; back: string }) {
  const record = item.evidence.find(row => String(row.id) === finding && row.file_path);
  const score = reputation(item);
  const bytes = (value?: number | null) => value == null ? '—' : value.toLocaleString('ko-KR') + ' B';
  return <div className="indicators-screen">
    <Title end={<a className="btn" href={back}>지표 상세 보기</a>}>Files</Title>
    {!record ? <Empty>해당 파일 근거가 저장되지 않았습니다.</Empty> : <>
      <section className="panel indicators-context-summary">
        <small>복원 파일</small><p className="mono">{record.file_path}</p>
      </section>
      <div className="indicators-grid indicators-context-grid">
        <section className="panel"><PanelHead title="파일 속성"/>
          <div className="indicators-preview indicators-file-info">
            <Facts items={[
              ['노드', shown(record.node_name)], ['Pod UID', shown(record.pod_uid)],
              ['PID', shown(record.host_pid)], ['해시 해석', hashCoverage(record.hash_coverage)],
              ['파일 크기', bytes(record.size_bytes)], ['복원 크기', bytes(record.recovered_bytes)]
            ]}/>
            {record.hash_coverage === 'partial' && <small className="indicators-hash-note">
              부분 해시는 VirusTotal 조회 제외
            </small>}
            <div className="indicators-file-bottom">
              <small>{record.hash_coverage === 'partial' ? '부분 데이터 SHA-256' : kindLabel(item.kind)}</small>
              <p className="mono">{item.value}</p>
            </div>
          </div>
        </section>
        <section className="panel"><PanelHead title="VirusTotal"/>
          <div className="indicators-preview indicators-context-reputation">
            <small>{kindLabel(item.kind)}</small><p className="mono">{shortValue(item)}</p>
            <strong className={score.tone}>{score.text}</strong>
            <TimeFacts item={item}/>
            <a className="btn primary" href={back}>지표 상세 보기</a>
          </div>
        </section>
      </div>
    </>}
  </div>;
}

function QueueScope() {
  return <section className="panel">
    <PanelHead title="조회 범위"/>
    <div className="indicators-preview">
      <h3>VirusTotal</h3>
      <Facts items={[
        ['공개 IP', '조회 대상'], ['공개 도메인', '허용 목록 일치 시 조회'], ['전체 파일 SHA-256', '조회 대상'],
        ['전체 URL', '로컬 전용'], ['사설 IP / 내부 DNS', '제외'], ['부분 파일 / Core', '제외']
      ]}/>
    </div>
  </section>;
}

export default function Indicators({ params, onPrepared }: LiveScreenProps) {
  const page = usePage(params);
  const activity = params.view === 'activity';
  const full = Boolean(params.indicator_id && (params.view === 'detail' || params.view === 'file'));
  const allowedStatuses = activity ? activityStatuses : indicatorStatuses;
  const status = allowedStatuses.find(value => value === params.status);
  const filtered = Boolean(params.kind || status);
  const refreshMs = onPrepared ? 0 : 5000;
  const list = useApi<IndicatorPage>(full ? null : '/indicators', {
    view: activity ? 'activity' : 'list', kind: params.kind, status,
    limit: pageSize, offset: (page - 1) * pageSize
  }, refreshMs);
  const totals = useApi<IndicatorPage>(!full && (activity || filtered) ? '/indicators' : null, { limit: 1 }, refreshMs);
  const summary = totals.data?.summary || list.data?.summary;
  const rows = list.data?.items || [];
  const indicators = rows.filter((row): row is Indicator => 'id' in row);
  const jobs = rows.filter((row): row is IndicatorActivity => 'job_id' in row);
  const id = params.indicator_id || (!activity ? indicators[0]?.id : undefined);
  const detail = useApi<IndicatorDetail>(!activity && id ? '/indicators/' + encodeURIComponent(id) : null, {}, refreshMs);
  if (useScreenPreparation(onPrepared, list, totals, detail)) return null;
  const link: Link = changes => href('indicators', { ...params, ...changes });
  const overview = link({ view: null, from: null, finding_id: null, page: null, status: null });
  const detailLink = link({ view: 'detail', indicator_id: id, finding_id: null });
  const updateFilter = (changes: RouteParams) => go('indicators', { ...params, ...changes, page: null, indicator_id: null });
  const availableStatuses = list.data?.available_statuses ?? [];
  const statusOptions = allowedStatuses.filter(value => activity || value === status || availableStatuses.includes(value));
  const showStatus = activity || Boolean(status) || (availableStatuses.length > 1 && statusOptions.length > 0);
  const filters = <div className="live-actions live-indicator-filters">
    <FilterMenu name="유형" options={kindOptions} selected={params.kind}
      onChange={kind => updateFilter({ kind, status: activity ? status : null })}/>
    {showStatus && <FilterMenu name="상태" options={statusOptions.map(id => ({ id, name: statuses[id] }))}
      selected={status} onChange={status => updateFilter({ status })}/>}
  </div>;
  const pager = list.data && list.data.total > list.data.limit && <PageNav page={page} data={list.data}
    go={next => go('indicators', { ...params, page: next, indicator_id: null })}/>;

  if (full) {
    const back = link({ view: params.from === 'activity' ? 'activity' : null, from: null, finding_id: null });
    return <QueryState query={detail}>{item => params.view === 'file'
      ? <FilePage item={item} finding={params.finding_id} back={detailLink}/>
      : <DetailPage item={item} link={link} back={back}/>}</QueryState>;
  }

  if (activity) {
    return <div className="indicators-screen live-screen">
      <Title end={<a className="btn" href={overview}>목록으로 돌아가기</a>}>조회 현황</Title>
      <Metrics items={[
        ['자동 조회 대상', shown(summary?.jobs?.targets)], ['VT 보고서 있음', shown(summary?.jobs?.found)],
        ['VT 보고서 없음', shown(summary?.jobs?.no_report)], ['조회 대기', shown(summary?.jobs?.waiting)]
      ]}/>
      <div className="indicators-grid indicators-queue-grid">
        <section className="panel">
          <PanelHead title="자동 조회 기록" end={filters}/>
          <QueryState query={list}>{data => jobs.length ? <div className="indicators-list" role="region" aria-label="자동 조회 목록" tabIndex={0}>
            <div className="indicators-row indicators-queue-row indicators-column-head">
              <span>조회 시각</span><span>대상</span><span>결과</span><span/>
            </div>
            {jobs.map(job => <a className="indicators-row indicators-queue-row indicators-select" key={job.job_id}
              href={link({ view: 'detail', from: 'activity', indicator_id: job.indicator_id })}>
              <small className="mono">{utc(job.attempted_at)}</small>
              <span><b className="mono">{shortValue(job)}</b><small>{kindLabel(job.kind)}{job.next_attempt_at && ' / 다음 시도 ' + utc(job.next_attempt_at)}</small></span>
              <span>{statuses[job.status]}</span><ArrowRight size={16} aria-hidden="true"/>
            </a>)}
          </div> : <div className="indicators-local-empty"><ScanLine size={42} aria-hidden="true"/>
            <h3>{data.feature?.available === false ? '저장된 조회 기록이 없습니다.' : filtered ? '조건에 맞는 조회 기록이 없습니다.' : '자동 조회 대상이 없습니다.'}</h3>
          </div>}</QueryState>
          {pager}
        </section>
        <QueueScope/>
      </div>
    </div>;
  }

  const workloadAvailable = indicators.some(row => row.workload_count != null);
  const showEmptyOverview = !filtered && page === 1 && !params.indicator_id &&
    list.data?.total === 0 && summary?.jobs?.targets === 0 && list.data.feature?.available !== false;
  return <div className="indicators-screen live-screen">
    <Title end={<a className="btn" href={link({ view: 'activity', page: null, indicator_id: null, status: null })}>조회 현황</a>}>Indicators</Title>
    <VirusTotalSettings targetCount={summary?.jobs?.targets} compact={showEmptyOverview}/>
    {showEmptyOverview ? <section className="panel indicators-zero-panel">
      <PanelHead title="VirusTotal 지표"/>
      <div className="indicators-zero-body">
        <Empty>외부 조회 대상 지표가 없습니다.</Empty>
        <a className="btn indicators-zero-link" href={href('network')}>내부 통신 보기</a>
      </div>
    </section> : <>
    <Metrics items={[
      ['전체 지표', shown(summary?.indicators ?? (!filtered ? list.data?.total : totals.data?.total))],
      [<>자동 조회 대상<HelpTip text="공개 IP와 전체 복원 파일의 SHA-256만 VirusTotal에 자동 조회합니다(사설 IP·내부 DNS·부분 해시 제외)."/></>, shown(summary?.jobs?.targets)],
      ['조회 완료', summary?.jobs ? summary.jobs.completed + ' / ' + summary.jobs.targets : '—'],
      ['악성 판정', shown(summary?.malicious), (summary?.malicious ?? 0) > 0 ? 'danger' : undefined]
    ]}/>
    <div className="indicators-grid indicators-overview-grid">
      <section className="panel">
        <PanelHead title="위협 지표 목록" sub="외부 위협 지표 기준" end={<span className="panel-meta-pill">{list.data ? list.data.total.toLocaleString('ko-KR') + '개' : ''}</span>}/>
        <div className="indicators-active-filters">{filters}</div>
        <QueryState query={list}>{data => <div className="indicators-list" role="region" aria-label="관측 지표 목록" tabIndex={0}>
          <div className="indicators-row indicators-column-head"><span>유형</span><span>지표</span><span>VirusTotal</span>
            <span>{workloadAvailable ? '워크로드' : '관측 근거'}</span><span/>
          </div>
          {indicators.map(row => {
            const score = reputation(row);
            return <a className="indicators-row indicators-select" key={row.id} aria-current={row.id === id ? 'true' : undefined}
              href={link({ indicator_id: row.id })}>
              <small className="mono">{kindLabel(row.kind)}</small>
              <span><b className="mono" title={row.value}>{breakableValue(row, true)}</b><small>관측 근거 {row.evidence_count.toLocaleString('ko-KR')}개</small></span>
              <span className="indicators-row-status">
                {(row.stats?.malicious ?? 0) > 0 && <i className="dot amber" aria-hidden="true"/>}{score.text}
              </span>
              <span className="mono">{workloadAvailable ? shown(row.workload_count) : row.evidence_count.toLocaleString('ko-KR')}</span>
              <ArrowRight size={16} aria-hidden="true"/>
            </a>;
          })}
          {!indicators.length && <Empty>{data.feature?.available === false ?
            '저장된 위협 지표 후보가 없습니다.' : '조건에 맞는 지표가 없습니다.'}</Empty>}
        </div>}</QueryState>
        {pager}
        <footer className="indicators-footer"><small>관측 출처</small><span>analysis.db</span></footer>
      </section>
      <section className="panel">
        <PanelHead title="선택한 지표" end={id && <a className="btn" href={detailLink}>지표 상세 보기</a>}/>
        {!id && !list.loading && <Empty>지표를 선택하세요.</Empty>}
        <QueryState query={detail}>{item => <SelectedIndicator item={item} link={link}/>}</QueryState>
      </section>
    </div>
    </>}
  </div>;
}
