import React, { useEffect, useRef } from 'react';
import { Empty, Facts, PanelHead, Title, go, href } from '../ui';
import { pageSize, usePage, useApi, QueryState, ResultList, RecordLink, PageNav, shown } from './api';
import type { ControlFlow, FunctionDetail, FunctionListItem, Page, Process, UrlParams } from './contracts';
import '../Cfg.css';

function Graph({ cfg, unit, params }: { cfg: ControlFlow; unit: { id: string }; params: UrlParams }) {
  const blocks = cfg.blocks || [];
  const edges = cfg.edges || [];
  const selected = blocks.find(block => block.start === params.block) || blocks[0];
  const canvas = useRef<HTMLCanvasElement>(null);
  const columns = 3;
  const height = Math.max(170, Math.ceil(blocks.length / columns) * 118 + 28);
  const point = (i: number) => ({ x: 28 + (i % columns) * 213, y: 24 + Math.floor(i / columns) * 118 });
  useEffect(() => {
    const ctx = canvas.current?.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, 668, height);
    const indexes = new Map(blocks.map((block, i) => [block.start, i]));
    edges.forEach(edge => {
      const from = indexes.get(edge.source), to = edge.target === null ? undefined : indexes.get(edge.target);
      if (from == null || to == null) return;
      const a = point(from), b = point(to);
      ctx.strokeStyle = edge.source === selected?.start ? '#83baff' : '#76879c';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(a.x + 89, a.y + 66);
      ctx.bezierCurveTo(a.x + 89, a.y + 97, b.x + 89, b.y - 23, b.x + 89, b.y);
      ctx.lineTo(b.x + 84, b.y - 6);
      ctx.moveTo(b.x + 89, b.y);
      ctx.lineTo(b.x + 94, b.y - 6);
      ctx.stroke();
    });
  }, [blocks, edges, height, selected]);
  return <>
    <div className="live-cfg-scroll" tabIndex={0} aria-label="저장된 기본 블록 그래프">
      <div className="live-cfg-canvas" style={{ height }}>
        <canvas ref={canvas} width={668} height={height} aria-hidden="true"/>
        {blocks.map((block, i) => {
          const { x, y } = point(i);
          return <button key={block.start} className="cfg-block live-cfg-block" type="button"
            aria-pressed={block === selected} style={{ left: x, top: y }}
            onClick={() => go('cfg', { ...params, function_id: unit.id, block: block.start })}>
            <strong>{block.start}</strong><small>{block.terminator}</small>
          </button>;
        })}
      </div>
    </div>
    {selected && <div className="pad">
      <Facts items={[
        ['선택 블록', selected.start], ['끝 주소', shown(selected.end)],
        ['명령어', shown(selected.instructions)], ['CFG 닫힘', shown(cfg.cfg_closed)]
      ]}/>
      <h4>저장된 분기</h4>
      {edges.filter(edge => edge.source === selected.start).map((edge, i) =>
        <div className="live-edge" key={i}>
          <span>{edge.kind} / {edge.status}</span>
          {blocks.some(block => block.start === edge.target) ?
            <a href={href('cfg', { ...params, function_id: unit.id, block: edge.target })}>{edge.target}</a> :
            <span>{shown(edge.target)}</span>}
        </div>)}
      {!!cfg.calls?.length && <><h4>저장된 호출</h4>
        {cfg.calls.slice(0, 50).map((call, i) => <div className="live-edge" key={i}>
          <span>{call.pc}</span><span>{shown(call.target_name || call.target)}</span>
        </div>)}</>}
    </div>}
  </>;
}

export default function Cfg({ params }: { params: UrlParams }) {
  const page = usePage(params);
  const targetPage = usePage({ page: params.target_page });
  const view = params.view === 'pseudocode' ? 'pseudocode' : 'cfg';
  const targets = useApi<Page<Process>>('/processes', {
    has_target: true, limit: pageSize, offset: (targetPage - 1) * pageSize
  });
  const process = useApi<Process>(params.process_id && '/processes/' + encodeURIComponent(params.process_id));
  const target = params.target_id || process.data?.target_id || (!params.process_id ? targets.data?.items[0]?.target_id : null);
  const functions = useApi<Page<FunctionListItem>>(target ? '/functions' : null, {
    target_id: target, limit: pageSize, offset: (page - 1) * pageSize
  });
  const id = params.function_id || functions.data?.items[0]?.id;
  const detail = useApi<FunctionDetail>(id && '/functions/' + encodeURIComponent(id), { view });
  return <div className="cfg-screen live-screen">
    <Title sub={process.data ? process.data.comm + ' / PID ' + process.data.pid : '저장된 코드 복원 결과'}>CFG</Title>
    <div className="code-grid">
      <section className="panel">
        <PanelHead title="함수 탐색"/>
        <QueryState query={targets}>{data => <div className="pad-inline">
          <label className="live-filter">분석 대상
            <select value={target || ''} onChange={event => go('cfg', { target_id: event.target.value, target_page: targetPage })}>
              {!target && <option value="">대상 선택</option>}
              {target && !data.items.some(p => p.target_id === target) && <option value={target}>{process.data?.comm || target}</option>}
              {Array.from(new Map(data.items.filter(p => p.target_id).map(p => [p.target_id!, p])).values()).map(p =>
                <option key={p.target_id!} value={p.target_id!}>{p.comm} / PID {p.pid} / {p.node}</option>)}
            </select>
          </label>
          {data.total > data.limit && <PageNav page={targetPage} data={data}
            go={next => go('cfg', { ...params, target_id: target, target_page: next })}/>}
        </div>}</QueryState>
        {!!process.error && <QueryState query={process}>{() => null}</QueryState>}
        {!target && !targets.loading && !process.loading && !process.error &&
          <Empty>{targets.data?.items.length ? '분석 대상을 선택하세요.' : '저장된 분석 대상이 없습니다.'}</Empty>}
        <QueryState query={functions}>{data => <ResultList data={data} page={page} empty="저장된 함수가 없습니다."
          go={page => go('cfg', { ...params, target_id: target, page, function_id: null, block: null })}
          render={fn => <RecordLink key={fn.id} current={fn.id === id} title={fn.name} subtitle={fn.start_addr}
            to={href('cfg', { ...params, target_id: fn.target_id, function_id: fn.id, block: null })}/>}/>}</QueryState>
      </section>
      <section className="panel">
        <PanelHead title={view === 'cfg' ? '함수 제어 흐름도' : 'Recovered Pseudocode'}
          sub={detail.data?.name}
          end={id && <a className="btn" href={href('cfg', {
            ...params, function_id: id, view: view === 'cfg' ? 'pseudocode' : 'cfg'
          })}>{view === 'cfg' ? '복원 의사코드' : '제어 흐름도'}</a>}/>
        {!id && !functions.loading && <Empty>분석 결과에서 복원된 함수를 선택하세요.</Empty>}
        <QueryState query={detail}>{unit => !unit.available ?
          <Empty>이 함수에는 해당 복원 결과가 저장되지 않았습니다.</Empty> :
          unit.view === 'cfg' ? <Graph cfg={unit.cfg} unit={unit} params={params}/> :
            <div className="pad"><p className="muted">복원된 표현 / {shown(unit.pseudocode.mode)}</p>
              <pre className="live-source">{unit.pseudocode.code}</pre>
            </div>}</QueryState>
      </section>
    </div>
  </div>;
}
