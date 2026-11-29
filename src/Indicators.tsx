import React, { useCallback, useEffect, useState } from 'react';
import { ArrowRight, ScanLine } from 'lucide-react';
import { indicators, type DemoIndicator } from './data';
import type { UrlParams } from './live/contracts';
import { labSockets } from './networkData';
import { Evidence } from './Network';
import IndicatorDetails, {
  EngineBar, formatLookupTime, indicatorContextHref, indicatorEvidence, indicatorFindings,
  indicatorListValue, indicatorProfile, indicatorReportTime, indicatorTone
} from './IndicatorDetails';
import { href, Title, Metrics, PanelHead, Facts, Empty, type Fact } from './ui';
import './Indicators.css';

const eligible = indicators.filter(item => item.eligible);
const lookupExamples = ['04:12:02', '04:12:18', '04:12:34', '04:12:50'];
const listNotes: Partial<Record<DemoIndicator['id'], string>> = {
  hash: 'checkoutd \u00b7 전체 파일', library: 'libpricing.so \u00b7 전체 파일'
};
const lookupScope: Fact[] = [
  ['공인 IP', '자동 조회'], ['공개 도메인', '자동 조회'], ['전체 파일 SHA-256', '자동 조회'],
  ['전체 URL', '로컬 전용'], ['사설 IP / 내부 DNS', '로컬 전용'], ['부분 파일 / Core', '대상 제외']
];

type LookupRun = {
  pending: DemoIndicator['id'][];
  checked: Partial<Record<DemoIndicator['id'], string>>;
  replay: boolean;
};

export function useLookupQueue() {
  const [run, setRun] = useState<LookupRun | null>(null);
  const pending = run?.pending ?? [];
  const checked = run?.checked ?? {};
  useEffect(() => {
    if (!run?.pending.length) return;
    const [id, ...remaining] = run.pending;
    const timer = setTimeout(() => {
      const timestamp = new Date().toISOString();
      setRun({
        ...run, pending: remaining,
        checked: run.replay ? run.checked : { ...run.checked, [id]: timestamp }
      });
    }, 900);
    return () => clearTimeout(timer);
  }, [run]);
  const start = useCallback((replay = false) => {
    setRun(previous => previous?.pending.length || (replay && previous) ? previous : {
      pending: eligible.map(item => item.id), checked: {}, replay
    });
  }, []);
  return { started: run !== null, pending, checked, start };
}

export type DemoLookupQueue = ReturnType<typeof useLookupQueue>;
export type DemoLookupProps = { params: UrlParams; queue: DemoLookupQueue };
type IndicatorSelection = { item: DemoIndicator; params: UrlParams };

export function statusFor(item: DemoIndicator, queue: DemoLookupQueue) {
  if (queue.pending[0] === item.id) return '조회 중';
  return queue.pending.includes(item.id) ? '조회 대기' : item.result.replace(', ', ' \u00b7 ');
}

function IndicatorFindings({ item, params }: IndicatorSelection) {
  return <div className="indicators-findings">
    <h3>발견 위치</h3>
    {indicatorFindings(item).map(finding => <a className="indicators-finding" key={finding.id}
      href={indicatorContextHref(item, params, finding.id)}>
      <span><b>{finding.pod}</b><small>{finding.id} / {item.type === 'SHA-256' ? finding.name?.split('/').at(-1) : finding.label}</small></span>
      <ArrowRight size={16} aria-hidden="true"/>
    </a>)}
  </div>;
}

function SelectedIndicator({ item, params, queue }: IndicatorSelection & { queue: DemoLookupQueue }) {
  const profile = indicatorProfile(item);
  const isHash = item.type === 'SHA-256';
  const pending = queue.pending.includes(item.id);
  const outcomes = pending ? undefined : profile.outcomes;
  const lookup = item.eligible && !pending ? formatLookupTime(queue.checked[item.id]) : '—';
  const relatedDomain = href('indicators', { ...params, id: 'domain', view: 'detail' });

  return <div className="indicators-preview">
    <div className="indicators-preview-title">
      <small>{item.type} / {profile.classification}</small>
      <p className={'mono' + (isHash ? ' indicators-hash' : '')}>
        {isHash ? <>{item.value.slice(0, 32)}<wbr/>{item.value.slice(32)}</> : item.value}
      </p>
    </div>
    <div className="indicators-score">
      <div><small>VirusTotal</small>{outcomes && <small>엔진 {outcomes.reduce((sum, count) => sum + count, 0)}개</small>}</div>
      <strong className={pending ? 'blue' : indicatorTone(item)}>{statusFor(item, queue)}</strong>
      {outcomes && <EngineBar outcomes={outcomes}/>}
      {!outcomes && <small className="mono">{pending ? '자동 조회 대기열' : item.eligible ? 'HTTP 404' : '조회 범위 / 도메인'}</small>}
    </div>
    <Facts items={[[ 'VT 마지막 분석', outcomes ? indicatorReportTime : '—' ], [ '자동 조회 시각', lookup ]]}/>
    <IndicatorFindings item={item} params={params}/>
    {!item.eligible && <a className="btn indicators-domain-button" href={relatedDomain}>도메인 결과 보기</a>}
  </div>;
}

function Overview({ params, queue, item, list }: DemoLookupProps & { item?: DemoIndicator; list: DemoIndicator[] }) {
  const ready = eligible.length - queue.pending.length;
  const flagged = indicators.filter(indicator => (indicator.hits ?? 0) > 0 && !queue.pending.includes(indicator.id)).length;
  const heading = queue.pending.length ? <span className="blue" role="status">자동 조회 중</span>
    : <a className="btn" href={href('indicators', { ...params, view: 'queue' })}>조회 현황</a>;

  return <div className="indicators-screen">
    <Title end={heading}>Indicators</Title>
    <Metrics items={[
      ['고유 지표', indicators.length], ['자동 조회 대상', eligible.length], ['조회 완료', ready + ' / ' + eligible.length],
      ['악성 판정 지표', !ready && queue.pending.length ? '—' : flagged]
    ]}/>
    <div className="indicators-grid indicators-overview-grid">
      <section className="panel">
        <PanelHead title="관측 지표" end={<small>{list.length}개</small>}/>
        {(params.type || params.eligible) && <div className="indicators-active-filters">
          <small>{[params.type, params.eligible && '자동 조회 대상'].filter(Boolean).join(' / ')}</small>
          <a className="btn" href={href('indicators', { id: item?.id })}>필터 해제</a>
        </div>}
        <div className="indicators-list">
          <div className="indicators-row indicators-column-head"><span>유형</span><span>지표</span><span>VirusTotal</span><span>워크로드</span><span/></div>
          {list.map(indicator => {
            const status = statusFor(indicator, queue);
            const summary = status === '탐지 0건' ? '탐지 0' : status;
            return <a className="indicators-row indicators-select" key={indicator.id} aria-current={indicator === item ? 'true' : undefined}
              href={href('indicators', { ...params, id: indicator.id })}>
              <small className="mono">{indicator.type}</small>
              <span><b className="mono">{indicatorListValue(indicator)}</b><small>{listNotes[indicator.id] || indicator.note.replace(' / ', ' \u00b7 ')}</small></span>
              <span className="indicators-row-status">{(indicator.hits ?? 0) > 0 && !queue.pending.includes(indicator.id) && <i className="dot amber" aria-hidden="true"/>}{summary}</span>
              <span className="mono">{new Set(indicatorFindings(indicator).map(record => record.pod)).size}</span>
              <ArrowRight size={16} aria-hidden="true"/>
            </a>;
          })}
          {!list.length && <Empty>조건에 맞는 지표가 없습니다.</Empty>}
        </div>
        <footer className="indicators-footer"><small>관측 출처</small><span>{'소켓 / HTTP \u00b7 TLS / 복원 파일'}</span></footer>
      </section>
      <section className="panel">
        <PanelHead title="선택한 지표" end={item && !queue.pending.length &&
          <a className="btn" href={href('indicators', { ...params, id: item.id, view: 'detail' })}>지표 상세 보기</a>}/>
        {item ? <SelectedIndicator item={item} params={params} queue={queue}/> : <Empty>지표를 선택하세요.</Empty>}
      </section>
    </div>
  </div>;
}

function LookupQueue({ params, queue }: DemoLookupProps) {
  const remaining = queue.pending.length;
  const ready = eligible.filter(item => !queue.pending.includes(item.id));
  const noReport = ready.filter(item => !indicatorProfile(item).outcomes).length;
  const latest = eligible.map(item => queue.checked[item.id]).filter(Boolean).sort().at(-1);
  const lastLookup = latest ? latest.slice(5, 10).replace('-', '.') + ' ' + latest.slice(11, 19) + ' UTC'
    : ready.length ? '11.24 ' + lookupExamples[ready.length - 1] + ' UTC' : '—';
  return <div className="indicators-screen">
    <Title end={<a className="btn" href={href('indicators', { ...params, view: undefined })}>Indicators로 돌아가기</a>}>조회 현황</Title>
    <Metrics items={[[ '자동 조회 대상', eligible.length ], [ '보고서 수신', ready.length - noReport ], [ '보고서 없음', noReport ], [ '조회 대기', remaining ]]}/>
    <div className="indicators-grid indicators-queue-grid">
      <section className="panel">
        <PanelHead title="자동 조회 기록"/>
        <div className="indicators-list">
          <div className="indicators-row indicators-queue-row indicators-column-head"><span>조회 시각 / UTC</span><span>대상</span><span>결과</span><span/></div>
          {eligible.map((item, index) => {
            const status = statusFor(item, queue);
            const pending = queue.pending.includes(item.id);
            const time = queue.checked[item.id]?.slice(11, 19) ?? lookupExamples[index];
            return <a className="indicators-row indicators-select indicators-queue-row" key={item.id}
              href={href('indicators', { ...params, id: item.id, view: 'detail' })}>
              <small className="mono">{pending ? '—' : time}</small>
              <span><b className="mono">{indicatorListValue(item)}</b><small>{item.type}</small></span>
              <span>{pending ? status : indicatorProfile(item).outcomes ? '보고서 수신' : '보고서 없음'}</span>
              <ArrowRight size={16} aria-hidden="true"/>
            </a>;
          })}
        </div>
        <footer className="indicators-footer"><small>마지막 조회</small><span className="mono">{lastLookup}</span>
          <button className="btn" type="button" onClick={() => queue.start()} disabled={remaining > 0}>예시 조회 재실행</button>
        </footer>
      </section>
      <section className="panel">
        <PanelHead title="조회 범위"/>
        <div className="indicators-preview"><h3>VirusTotal</h3><Facts items={lookupScope}/></div>
        <footer className="indicators-footer"><small>파일 전송</small><span>해시만 조회</span></footer>
      </section>
    </div>
  </div>;
}

function LocalObservations() {
  const ips = new Set(labSockets.map(row => row.peer.split(':')[0])).size;
  return <div className="indicators-screen">
    <Title>Indicators</Title>
    <Metrics items={[[ '자동 조회 대상', 0 ], [ '고유 상대 IP', ips ], [ 'ESTABLISHED 소켓', labSockets.length ], [ '절대 URL 기록', 9 ]]}/>
    <div className="indicators-grid indicators-local-grid">
      <section className="panel">
        <PanelHead title="자동 조회"/>
        <div className="indicators-local-empty">
          <ScanLine size={54} strokeWidth={0.75} aria-hidden="true"/><h3>조회 대상 없음</h3><p>외부 API 호출 0건</p>
        </div>
        <footer className="indicators-footer"><small>분석 결과</small><span className="mono">api-usage-lab / analysis-verified</span></footer>
      </section>
      <section className="panel">
        <PanelHead title="로컬 관측"/>
        <div className="indicators-preview indicators-observations">
          <small>소켓 목적지</small><Facts items={[[ '고유 상대 IP', ips ], [ '공인 IP', 0 ]]}/>
          <small>절대 URL 호스트</small><Facts items={[[ 'kubernetes.default.svc', '8건' ], [ '127.0.0.1', '1건' ]]}/>
          <a className="btn" href={href('network')}>Network 보기</a>
        </div>
      </section>
    </div>
  </div>;
}

export default function Indicators({ params, queue }: DemoLookupProps) {
  const { start, started } = queue;
  useEffect(() => {
    if (!params.view && !params.record && !params.type && !params.eligible && !started) start(true);
  }, [params.view, params.record, params.type, params.eligible, start, started]);
  const list = indicators.filter(item => (!params.type || item.type === params.type) && (!params.eligible || item.eligible));
  const item = list.find(item => item.id === params.id) || list[0];
  const detail = indicators.find(item => item.id === params.id) || item;
  if (params.record) return <Evidence entry={indicatorEvidence(detail, params.record)}
    back={href('indicators', { ...params, record: undefined })}/>;
  if (params.view === 'queue') return <LookupQueue params={params} queue={queue}/>;
  if (params.view === 'local') return <LocalObservations/>;
  if (params.view === 'detail' && detail) return <IndicatorDetails item={detail} params={params}
    status={statusFor(detail, queue)} pending={queue.pending.includes(detail.id)} checkedAt={queue.checked[detail.id]}/>;
  return <Overview params={params} queue={queue} item={item} list={list}/>;
}
