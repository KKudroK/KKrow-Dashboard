import React from 'react';
import { ArrowRight } from 'lucide-react';
import { evidenceById, type DemoEvidence, type DemoIndicator, type DemoSocket } from './data';
import type { UrlParams } from './routeTypes';
import { Facts, PanelHead, Title, href, type Fact } from './ui';
import './IndicatorDetails.css';

const relatedDomain = 'one.one.one.one';
export const indicatorReportTime = '11.23 19:06 UTC';
export const indicatorLookupTime = '11.24 04:12 UTC';

type EngineOutcomes = readonly [malicious: number, suspicious: number, other: number];
type FindingProfile = {
  id: string;
  label: string;
  fields?: { fd?: number; name?: string; pid?: number; pod?: string };
};
type IndicatorProfile = {
  classification: string;
  findings: FindingProfile[];
  attributes: Fact[];
  action?: string;
} & ({ outcomes: EngineOutcomes; statusFields?: never } | { outcomes?: never; statusFields: Fact[] });

export type IndicatorFinding = (DemoEvidence | DemoSocket) & {
  label: string;
  fd?: number;
  name?: string;
  peer?: string;
};

// The IoC display IDs in Figma differ from the underlying Network fixture IDs.
const details: Record<DemoIndicator['id'], IndicatorProfile> = {
  domain: {
    classification: '공개 도메인',
    outcomes: [0, 0, 91],
    findings: [
      { id: 'NET-004', label: 'TLS SNI' },
      { id: 'NET-012', label: 'HTTP Host' },
      { id: 'HTTP-017', label: 'HTTP 요청 버퍼' }
    ],
    attributes: [['관측 필드', 'TLS SNI / HTTP Host'], ['정규화된 도메인', relatedDomain], ['관측된 URL', '1개']],
    action: '통신 근거 보기'
  },
  ip: {
    classification: '공인 IPv4',
    outcomes: [0, 0, 91],
    findings: [{ id: 'NET-009', label: 'TCP socket / conntrack', fields: { fd: 22 } }],
    attributes: [['주소 체계', 'IPv4'], ['통신 상대', '1.1.1.1:443'], ['소켓', 'TCP / FD 22']],
    action: '소켓 근거 보기'
  }
};

export function indicatorProfile(item: DemoIndicator) {
  return details[item.id];
}

export function indicatorTone(item: DemoIndicator) {
  return (item.hits ?? 0) > 0 ? 'amber' : item.hits === 0 ? 'blue' : 'muted';
}

export function indicatorContextHref(item: DemoIndicator, params: UrlParams = {}, findingId?: string) {
  return href('network', {
    indicator: item.id, selected: findingId,
    type: params.type, eligible: params.eligible
  });
}

export function EngineBar({ outcomes }: { outcomes: EngineOutcomes }) {
  const total = outcomes.reduce((sum, count) => sum + count, 0);
  const colors = ['amber', 'purple', 'gray'];
  return <div className="bar ioc-report-bar" aria-hidden="true">{colors.map((color, index) =>
    outcomes[index] > 0 && <i key={color} className={color} style={{ width: 100 * outcomes[index] / total + '%' }}/>
  )}</div>;
}

export function indicatorFindings(item?: DemoIndicator): IndicatorFinding[] {
  if (!item) return [];
  return details[item.id].findings.flatMap(({ id, label, fields }, index) => {
    const evidence = evidenceById(item.refs[index]);
    return evidence ? [{ ...evidence, ...fields, id, label }] : [];
  });
}

export function indicatorEvidence(item: DemoIndicator | undefined, id: string) {
  if (!item) return undefined;
  const findings = indicatorFindings(item);
  const displayId = details[item.id].findings[item.refs.indexOf(id)]?.id;
  return findings.find(finding => finding.id === id) ?? findings.find(finding => finding.id === displayId);
}

export function OutcomeCounts({ outcomes }: { outcomes: EngineOutcomes }) {
  const total = outcomes.reduce((sum, count) => sum + count, 0);
  const keys = [['악성', 'amber'], ['의심', 'purple'], ['기타 응답', 'gray']];
  return <>
    <div className="ioc-report-engines"><span>분석 엔진</span><b>{total}개</b></div>
    <EngineBar outcomes={outcomes}/>
    <dl className="ioc-report-counts">{keys.map(([label, color], index) => <div key={label}>
      <dt><i className={'dot ' + color} aria-hidden="true"/>{label}</dt><dd>{outcomes[index]}</dd>
    </div>)}</dl>
  </>;
}

export function formatLookupTime(timestamp?: string) {
  if (!timestamp) return indicatorLookupTime;
  const utc = timestamp.slice(0, 16);
  return utc.slice(5, 10).replace('-', '.') + ' ' + utc.slice(11) + ' UTC';
}

export default function IndicatorDetails({ item, params, status, pending, checkedAt }: {
  item: DemoIndicator; params: UrlParams; status: string; pending: boolean; checkedAt?: string;
}) {
  const detail = details[item.id];
  const tone = pending ? 'blue' : indicatorTone(item);
  const lookupFields: Fact[] = [['VT 마지막 분석', !pending && detail.outcomes ? indicatorReportTime : '—'],
    ['자동 조회 시각', pending ? '—' : formatLookupTime(checkedAt)]];
  const evidenceHref = indicatorContextHref(item, params);
  const records = indicatorFindings(item);
  const workloadCount = new Set(records.map(record => record.pod)).size;

  return <div className="ioc-details">
    <Title end={<a className="btn" href={href('indicators', { ...params, id: item.id, view: undefined })}>목록 보기</a>}>
      Indicator Details
    </Title>
    <section className="panel ioc-value-summary" aria-label="지표">
      <div><span className="blue mono">{item.type}</span><small>워크로드 {workloadCount}개</small></div>
      <p className="mono">{item.value}</p>
    </section>
    <div className="ioc-details-grid">
      <section className="panel ioc-report">
        <PanelHead title="VirusTotal 분석 결과"/>
        <div className="ioc-report-content">
          <p className={'ioc-report-status ' + tone} role="status">{status}</p>
          {!pending && (detail.outcomes ? <OutcomeCounts outcomes={detail.outcomes}/> : <Facts items={detail.statusFields}/>)}
        </div>
        <div className="ioc-report-times"><Facts items={lookupFields}/></div>
      </section>
      <div className="ioc-details-side">
        <section className="panel">
          <PanelHead title="발견 위치"/>
          <div className="ioc-finding-list" role="region" aria-label="발견 위치" tabIndex={0}>
            {records.map(record => <a key={record.id} href={indicatorContextHref(item, params, record.id)}>
              <span className="ioc-finding-id mono blue" title={record.id}>{record.id}</span>
              <span><strong>{record.pod}</strong><small>{record.label}</small></span>
              <ArrowRight size={16} aria-hidden="true"/>
            </a>)}
          </div>
        </section>
        <section className="panel">
          <PanelHead title="아티팩트 속성"/>
          <div className="ioc-attributes">
            <Facts items={detail.attributes}/>
            {detail.action && <a className="btn" href={evidenceHref}>{detail.action}</a>}
          </div>
        </section>
      </div>
    </div>
  </div>;
}
