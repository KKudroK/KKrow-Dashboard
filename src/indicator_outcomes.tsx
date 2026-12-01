import React from 'react';

export type EngineOutcomes = readonly [malicious: number, suspicious: number, other: number];

export function EngineBar({ outcomes }: { outcomes: EngineOutcomes }) {
  const total = outcomes.reduce((sum, count) => sum + count, 0);
  const colors = ['amber', 'purple', 'gray'];
  return <div className="bar ioc-report-bar" aria-hidden="true">{colors.map((color, index) =>
    outcomes[index] > 0 && <i key={color} className={color} style={{ width: 100 * outcomes[index] / total + '%' }}/>
  )}</div>;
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
