import { useEffect, useRef, useState } from 'react';
import CfgGraph, { blockContains, type ControlFlow } from './CfgGraph';
import { RecoveredEditor } from './RecoveredCode';
import FilterMenu from './FilterMenu';
import { CfgSkeleton } from './Skeleton';
import { Empty, Facts, PanelHead, Title, go, href } from './ui';
import type { UrlParams } from './routeTypes';
import codeIcon from './assets/cfg/code.png';

type Row = Record<string, unknown>;
type Detail = { unit: Row; flow: ControlFlow | null; outgoing_edges: Row[]; incoming_edges: Row[] };
const key = (row: Row) => JSON.stringify([row.node_id, row.target_id, row.unit_id]);

export default function V13Cfg({ params, rows, error }: { params: UrlParams; rows?: Row[]; error: string }) {
  const emptyEditor = params.view === 'source' && params.empty === '1';
  const unit = emptyEditor ? undefined : params.unit || (rows?.[0] && String(rows[0].unit_id));
  const node = params.unit || emptyEditor ? params.node : rows?.[0]?.node_id;
  const target = params.unit || emptyEditor ? params.target_id : rows?.[0]?.target_id;
  const url = unit && node && target ? '/api/v1/v13/code/' + encodeURIComponent(unit) + '?' +
    new URLSearchParams({ node: String(node), target_id: String(target) }) : '';
  const picker = useRef<HTMLDetailsElement>(null);
  const closePicker = () => { if (picker.current) { picker.current.open = false; picker.current.querySelector('summary')?.focus(); } };
  const [result, setResult] = useState<{ url: string; data?: Detail; error?: string }>();
  useEffect(() => {
    if (!url) return;
    const cancel = new AbortController();
    fetch(url, { signal: cancel.signal }).then(async response => {
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message || String(response.status));
      if (!cancel.signal.aborted) setResult({ url, data: body.data });
    }).catch(e => { if (!cancel.signal.aborted) setResult({ url, error: String(e) }); });
    return () => cancel.abort();
  }, [url]);
  const detail = result?.url === url ? result.data : undefined;
  const fault = error || (result?.url === url ? result.error : '');
  const flow = detail?.flow, row = detail?.unit;
  const block = flow?.blocks.find(b => b.start === params.block) || flow?.blocks[0];
  const source = flow?.pseudocode_text || flow?.disassembly_text;
  const select = (row: Row) => go('cfg', { node: String(row.node_id), target_id: String(row.target_id), unit: String(row.unit_id) });
  if (params.view === 'source') {
    const entry = (r: Row) => ({ id: String(r.unit_id), name: String(r.name), address: String(r.start_addr || '') });
    const entries = (rows || []).filter(r => r.node_id === node && r.target_id === target).map(entry);
    if (row && !entries.some(r => r.id === unit)) entries.unshift(entry(row));
    const scope = { node: node && String(node), target_id: target && String(target) } as UrlParams;
    return <RecoveredEditor processName={String(row?.comm || '')} targetId={JSON.stringify([node, target])}
      entries={entries} selected={row && entry(row)} selectedId={unit} total={entries.length}
      graphLink={href('cfg', { ...scope, unit, block: params.block })}
      codeLink={id => href('cfg', { ...scope, view: 'source', unit: id, empty: id ? undefined : '1' })}
      assembly={!!flow && !flow.pseudocode_text} source={source?.split(/\r?\n/)}
      state={unit && <Empty>{fault || (!detail ? '함수를 불러오는 중입니다.' : '저장된 코드가 없습니다.')}</Empty>}/>;
  }
  if (!fault && !detail && (!rows || url)) return <CfgSkeleton/>;
  const pseudoLines = flow?.pseudocode_text?.split(/\r?\n/);
  const snippet = block && pseudoLines && flow?.pseudocode_line_map?.filter(line => line.pcs.some(pc => blockContains(block, pc)))
    .map(line => pseudoLines[line.line - 1]).filter(line => line !== undefined).join('\n');
  const calls = block && flow?.calls?.filter(call => call.block === block.start);
  return <div className="cfg-screen live-screen cfg-graph-screen">
    <Title sub={row && [row.comm, row.module_path].filter(Boolean).join(' / ')} end={<div className="cfg-page-actions">
      {source && <a className="btn primary cfg-code-link" href={href('cfg', { ...params, node: String(node), target_id: String(target), unit, view: 'source' })}>
        <img src={codeIcon} alt="" width="17" height="17"/>{flow?.pseudocode_text ? '함수별 의사코드' : '어셈블리 목록'}</a>}
    </div>}>CFG</Title>
    <div className="cfg-layout">
      <section className="panel cfg-flow-panel"><PanelHead title={String(row?.name || '함수 제어 흐름도')} sub={row && String(row.start_addr)}
        end={<details className="live-cfg-picker" ref={picker} onKeyDown={event => {
          if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); closePicker(); }
        }}>
          <summary className="btn">함수 탐색</summary>
          <div className="live-cfg-options">
            {!!rows?.length && <FilterMenu name="함수" includeAll={false} allLabel={String(row?.name || '함수 선택')}
              options={rows.map(r => ({ id: key(r), name: [r.name, r.start_addr].filter(Boolean).join(' / ') }))} selected={row && key(row)}
              onChange={id => { const next = rows.find(r => key(r) === id); if (next) { closePicker(); select(next); } }}/>}
            <a className="btn" href={href('code', { node: params.node, target_id: params.target_id })}>함수 목록</a>
          </div>
        </details>}/>
        <div className="live-cfg-flow">{fault ? <Empty>{fault}</Empty> :
          flow ? <CfgGraph cfg={flow} selected={block?.start} select={block => go('cfg', { ...params, block })}/> :
          <Empty>저장된 기본 블록이 없습니다.</Empty>}</div>
      </section>
      <section className="panel cfg-inspector"><PanelHead title="블록 상세"/>
        {block && flow ? <div className="cfg-detail-content">
          <h3 className="mono">B{flow.blocks.indexOf(block)} <span>{block.start}</span></h3>
          <small className="mono cfg-range">{block.start} – {block.end}</small>
          <Facts items={[[ '명령 수', block.instructions ], ['종료 명령', block.terminator],
            ['호출', calls?.map(call => call.target_name || call.target || call.kind).join(', ') || '—'],
            ['후속 블록', flow.edges.filter(e => e.source === block.start).map(e => e.target || e.status).join(', ') || '—']]}/>
          {snippet && <section className="cfg-snippet"><h4>블록 의사코드</h4><pre>{snippet}</pre></section>}
        </div> : <Empty>선택한 블록이 없습니다.</Empty>}
      </section>
    </div>
  </div>;
}
