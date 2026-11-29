import React from 'react';
import { ArrowRight } from 'lucide-react';
import { evidenceById, type DemoEvidence, type DemoIndicator, type DemoSocket } from './data';
import type { UrlParams } from './live/contracts';
import { Facts, PanelHead, Title, href, type Fact } from './ui';
import './IndicatorDetails.css';

const relatedDomain = 'one.one.one.one';
export const indicatorReportTime = '11.23 19:06 UTC';
export const indicatorLookupTime = '11.24 04:12 UTC';
const dumpTime = '11.24 03:14 UTC';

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
  related?: { id: DemoIndicator['id']; label: string };
  file?: { format: string; bytes: string; process: string; cfg?: boolean };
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
      { id: 'NET-012', label: 'HTTP Host' }
    ],
    attributes: [['관측 필드', 'TLS SNI / HTTP Host'], ['정규화된 도메인', relatedDomain], ['관측된 URL', '1개']],
    related: { id: 'url', label: '연관 URL 보기' }
  },
  ip: {
    classification: '공인 IPv4',
    outcomes: [0, 0, 91],
    findings: [{ id: 'NET-009', label: 'TCP socket / conntrack', fields: { fd: 22 } }],
    attributes: [['주소 체계', 'IPv4'], ['통신 상대', '1.1.1.1:443'], ['소켓', 'TCP / FD 22']],
    action: '소켓 근거 보기'
  },
  hash: {
    classification: '실행 파일',
    file: { format: 'ELF64 / executable', bytes: '92,160 B', process: 'checkoutd / PID 18420', cfg: true },
    outcomes: [3, 1, 66],
    findings: [{ id: 'FILE-008', label: '/usr/local/bin/checkoutd' }],
    attributes: [['파일명', 'checkoutd'], ['복원 크기', '92,160 / 92,160 B'], ['누락 바이트', '0 B']],
    action: '파일 열기'
  },
  library: {
    classification: '공유 라이브러리',
    file: { format: 'ELF64 / shared object', bytes: '24,576 B', process: 'paymentd' },
    findings: [{ id: 'FILE-011', label: '/opt/payment/lib/libpricing.so', fields: { name: '/opt/payment/lib/libpricing.so' } }],
    attributes: [['파일명', 'libpricing.so'], ['복원 크기', '24,576 / 24,576 B'], ['누락 바이트', '0 B']],
    statusFields: [['응답 코드', '404 NotFoundError'], ['조회 식별자', '전체 파일 SHA-256'], ['조회 방식', '기존 보고서 자동 조회']],
    action: '파일 열기'
  },
  url: {
    classification: '절대 URL',
    findings: [{ id: 'HTTP-017', label: 'HTTP 요청 버퍼', fields: {
      pod: 'checkout-api-7c9d', pid: 18420, name: 'https://' + relatedDomain + '/status'
    } }],
    attributes: [['스킴', 'https'], ['호스트', relatedDomain], ['경로', '/status']],
    statusFields: [['관측 출처', 'HTTP 요청 버퍼'], ['외부 조회 단위', '도메인'], ['연결된 지표', relatedDomain]],
    related: { id: 'domain', label: '도메인 상세 보기' }
  }
};

export function indicatorProfile(item: DemoIndicator) {
  return details[item.id];
}

export function indicatorTone(item: DemoIndicator) {
  return (item.hits ?? 0) > 0 ? 'amber' : item.hits === 0 ? 'blue' : 'muted';
}

export function indicatorListValue(item: DemoIndicator) {
  if (item.type === 'SHA-256') return item.value.slice(0, 8) + '…' + item.value.slice(-8);
  return item.type === 'URL' ? item.value.replace(/^https?:\/\//, '') : item.value;
}

export function indicatorContextHref(item: DemoIndicator, params: UrlParams = {}, findingId?: string) {
  return href(item.type === 'SHA-256' ? 'files' : 'network', {
    indicator: item.id === 'url' ? 'domain' : item.id, selected: findingId,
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
  const local = !item.eligible;
  const tone = pending ? 'blue' : indicatorTone(item);
  const lookupFields: Fact[] = local
    ? [['덤프 수집', dumpTime], ['URL 조회 시각', '—']]
    : [['VT 마지막 분석', !pending && detail.outcomes ? indicatorReportTime : '—'],
      ['자동 조회 시각', pending ? '—' : formatLookupTime(checkedAt)]];
  const evidenceHref = indicatorContextHref(item, params);
  const relatedHref = detail.related && href('indicators', { ...params, id: detail.related.id, view: 'detail' });
  const records = indicatorFindings(item);
  const workloadCount = new Set(records.map(record => record.pod)).size;

  return <div className="ioc-details">
    <Title end={<a className="btn" href={href('indicators', { ...params, id: item.id, view: undefined })}>목록 보기</a>}>
      Indicator Details
    </Title>
    <section className="panel ioc-value-summary" aria-label="지표">
      <div><span className="blue mono">{item.type}</span><small>워크로드 {workloadCount}개</small></div>
      <p className={'mono' + (item.type === 'SHA-256' ? ' ioc-summary-hash' : '')}>{item.value}</p>
    </section>
    <div className="ioc-details-grid">
      <section className="panel ioc-report">
        <PanelHead title={local ? '외부 조회' : 'VirusTotal 분석 결과'}/>
        <div className="ioc-report-content">
          <p className={'ioc-report-status ' + tone} role="status">{status}</p>
          {!pending && (detail.outcomes ? <OutcomeCounts outcomes={detail.outcomes}/> : <Facts items={detail.statusFields}/>)}
          {local && detail.related && <a className="btn" href={relatedHref}>{detail.related.label}</a>}
        </div>
        <div className="ioc-report-times"><Facts items={lookupFields}/></div>
      </section>
      <div className="ioc-details-side">
        <section className="panel">
          <PanelHead title="발견 위치"/>
          <div className="ioc-finding-list">
            {records.map(record => <a key={record.id} href={indicatorContextHref(item, params, record.id)}>
              <span className="ioc-finding-id mono blue">{record.id}</span>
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
            {detail.related && !local && <a className="btn" href={relatedHref}>{detail.related.label}</a>}
          </div>
        </section>
      </div>
    </div>
  </div>;
}
