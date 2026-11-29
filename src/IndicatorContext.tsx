import React from 'react';
import { ArrowRight } from 'lucide-react';
import { indicators, type DemoEvidence, type DemoIndicator } from './data';
import { Evidence } from './Network';
import { statusFor, type DemoLookupProps, type DemoLookupQueue } from './Indicators';
import {
  formatLookupTime, indicatorFindings, indicatorListValue, indicatorProfile, indicatorReportTime,
  indicatorTone, type IndicatorFinding
} from './IndicatorDetails';
import { Empty, Facts, href, PanelHead, Title } from './ui';

type NetworkFinding = IndicatorFinding |
  (Pick<DemoEvidence, 'id' | 'pod' | 'pid' | 'name' | 'type' | 'source'> & { label: string; peer?: never });

function networkFindings(item: DemoIndicator): NetworkFinding[] {
  const findings = indicatorFindings(item);
  if (item.id === 'domain') return [...findings, ...indicatorFindings(indicators.find(value => value.id === 'url'))];
  const [socket] = findings;
  if (!socket?.peer) return findings;
  return [
    { ...socket, label: 'TCP socket / FD ' + socket.fd },
    { id: 'NFT-009', pod: socket.pod, pid: socket.pid ?? undefined, name: socket.peer,
      type: 'conntrack', label: 'conntrack / original', source: 'original' }
  ];
}

function Reputation({ item, queue, detailLink }: { item: DemoIndicator; queue: DemoLookupQueue; detailLink: string }) {
  const { outcomes } = indicatorProfile(item);
  const pending = queue.pending.includes(item.id);
  const status = statusFor(item, queue);
  const count = !pending && outcomes ? outcomes.reduce((sum, value) => sum + value, 0) : '—';
  return <section className="panel">
    <PanelHead title="VirusTotal"/>
    <div className="indicators-preview indicators-context-reputation">
      <small>{item.type}</small>
      <p className="mono">{indicatorListValue(item)}</p>
      <strong className={pending ? 'blue' : indicatorTone(item)}>{status}</strong>
      <Facts items={[
        ['탐지 엔진', count], ['VT 마지막 분석', !pending && outcomes ? indicatorReportTime : '—'],
        ['자동 조회 시각', pending ? '—' : formatLookupTime(queue.checked[item.id])]
      ]}/>
      <a className="btn primary" href={detailLink}>지표 상세 보기</a>
    </div>
  </section>;
}

function FileContext({ item, record }: { item: DemoIndicator; record: Pick<IndicatorFinding, 'id' | 'pod' | 'pid'> }) {
  const { file } = indicatorProfile(item);
  if (!file) return null;
  return <section className="panel">
    <PanelHead title="파일 속성"/>
    <div className="indicators-preview indicators-file-info">
      <Facts items={[
        ['증거 ID', record.id], ['Pod', record.pod], ['프로세스', file.process], ['형식', file.format.replace(' / ', ' \u00b7 ')],
        ['파일 크기', file.bytes], ['복원 크기', file.bytes], ['누락 바이트', '0 B']
      ]}/>
      <div className="indicators-file-bottom">
        <small>전체 파일 SHA-256</small><p className="mono">{item.value}</p>
        <div className="indicators-file-links">
          <a className="indicators-finding" href={href('workload', { pid: record.pid })}>
            <span><b>{record.pod}</b><small>Workload Relation / {file.process.split(' / ')[0]}</small></span>
            <ArrowRight size={16} aria-hidden="true"/>
          </a>
          {file.cfg && <a className="btn" href={href('cfg', { pid: record.pid })}>CFG 보기</a>}
        </div>
      </div>
    </div>
  </section>;
}

export default function IndicatorContext({ params, queue }: DemoLookupProps) {
  const item = indicators.find(value => value.id === params.indicator && value.eligible);
  if (!item) return <section className="panel"><Empty>연결된 지표가 없습니다.</Empty>
    <div className="pad"><a className="btn" href={href('indicators')}>지표 목록 보기</a></div></section>;

  const file = item.type === 'SHA-256';
  const page = file ? 'files' : 'network';
  const detailLink = href('indicators', { id: item.id, view: 'detail', type: params.type, eligible: params.eligible });
  const records = file ? indicatorFindings(item) : networkFindings(item);
  const fileRecord = file ? records.at(0) : undefined;
  if (params.record) return <Evidence entry={records.find(record => record.id === params.record)}
    back={href(page, { ...params, record: undefined })}/>;

  return <div className="indicators-screen">
    <Title>{file ? 'Files' : 'Network'}</Title>
    <section className="panel indicators-context-summary">
      <small>{file ? '복원 파일' : '통신 근거'}</small>
      <p className="mono">{file ? fileRecord?.name : item.value}</p>
    </section>
    <div className="indicators-grid indicators-context-grid">
      {file ? fileRecord && <FileContext item={item} record={fileRecord}/> : <section className="panel">
        <PanelHead title="관측 기록"/>
        <div className="indicators-records">
          {records.map(record => <a key={record.id} className="indicators-finding indicators-context-record"
            aria-current={params.selected === record.id ? 'true' : undefined}
            href={href(page, { ...params, record: record.id })}>
            <div>
              <div><span className="blue mono">{record.id}</span><b>{record.pod}</b></div>
              <small>{record.label}</small><span className="mono">{record.peer || record.name}</span>
            </div>
            <ArrowRight size={16} aria-hidden="true"/>
          </a>)}
        </div>
        <footer className="indicators-footer"><small>사건</small><span className="mono">K-024</span></footer>
      </section>}
      <Reputation item={item} queue={queue} detailLink={detailLink}/>
    </div>
  </div>;
}
