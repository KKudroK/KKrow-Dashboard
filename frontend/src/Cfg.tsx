import { useId } from 'react';
import { blocks, contexts, contextFor, functions } from './data';
import type { DemoBlock, DemoBlockId, DemoProcess } from './data';
import type { UrlParams } from './routeTypes';
import { Title, PanelHead, href, go, Facts, BackLink, Empty } from './ui';
import RecoveredCode from './RecoveredCode';
import codeIcon from './assets/cfg/code.png';
import './Cfg.css';

const graphWidth = 793;
const graphHeight = 597;
const blockBounds: Record<DemoBlockId, [number, number, number, number]> = {
  B0: [252, 72, 258, 107],
  B1: [35, 239, 296, 111],
  B2: [437, 239, 299, 111],
  B3: [252, 428, 258, 88]
};

function BlockEdges() {
  const arrow = useId();
  return <svg className="cfg-edges" viewBox={'0 0 ' + graphWidth + ' ' + graphHeight} preserveAspectRatio="none" aria-hidden="true">
    <defs>
      <marker id={arrow} markerWidth="10" markerHeight="12" refX="8" refY="6" orient="auto" markerUnits="userSpaceOnUse">
        <path d="M2 2 L8 6 L2 10" fill="none" stroke="context-stroke" strokeWidth="2"/>
      </marker>
    </defs>
    <path className="cfg-edge-blue" d="M381 179 V204 H182 V239" markerEnd={'url(#' + arrow + ')'}/>
    <path className="cfg-edge-purple" d="M381 204 H579 V239" markerEnd={'url(#' + arrow + ')'}/>
    <path className="cfg-edge-neutral" d="M182 350 V392 H579 V350"/>
    <path className="cfg-edge-neutral" d="M381 392 V428" markerEnd={'url(#' + arrow + ')'}/>
  </svg>;
}

function ControlFlow({ process, selected, select }: {
  process: DemoProcess;
  selected: DemoBlock;
  select: (id: DemoBlockId) => void;
}) {
  return <section className="panel cfg-flow-panel">
    <PanelHead title={functions[0].name} sub={[process.name, process.runtime, 'linux-amd64'].join(' / ')}/>
    <div className="cfg-canvas-scroll" role="region" aria-label="Function control flow graph" tabIndex={0}>
      <div className="cfg-canvas">
        <BlockEdges/>
        <span className="cfg-branch-label" aria-hidden="true" style={{ left: 100 * 191 / graphWidth + '%', top: 100 * 208 / graphHeight + '%' }}>true</span>
        <span className="cfg-branch-label" aria-hidden="true" style={{ left: 100 * 509 / graphWidth + '%', top: 100 * 208 / graphHeight + '%' }}>false</span>
        {blocks.map(block => {
          const [x, y, width, height] = blockBounds[block.id];
          const bounds = {
            left: 100 * x / graphWidth + '%',
            top: 100 * y / graphHeight + '%',
            width: 100 * width / graphWidth + '%',
            height: 100 * height / graphHeight + '%'
          };
          return <button className={'cfg-block' + (block.tone ? ' cfg-block-error' : '')} type="button" key={block.id}
            aria-pressed={selected === block} title={block.label} style={bounds} onClick={() => select(block.id)}>
            <span className="cfg-block-title mono">{block.id}<span>{block.address}</span></span>
            <code>{block.asm.map(line => {
              const [mnemonic, operands] = line.split(/\s{2,}/, 2);
              return <span key={line} className={mnemonic === 'CALL' ? block.tone : undefined}>
                <span>{mnemonic}{operands && ' '}</span><span>{operands}</span>
              </span>;
            })}</code>
          </button>;
        })}
      </div>
    </div>
  </section>;
}

function BlockDetails({ block, pid, codeLink }: {
  block: DemoBlock;
  pid: number;
  codeLink: (name: string) => string;
}) {
  const range = block.endAddress ? block.address + ' – ' + block.endAddress : block.address;
  const called = block.call ? <a className={block.tone} href={codeLink(block.call)}>{block.call}</a> : 'N/A';
  return <section className="panel cfg-inspector">
    <PanelHead title="Block Details"/>
    <div className="cfg-detail-content">
      <h3 className={block.tone ? 'mono ' + block.tone : 'mono'}>{block.id}<span>{block.address}</span></h3>
      <small className="mono cfg-range">{range}</small>
      <Facts items={[
        ['Called functions', called], ['Successors', block.next],
        ...(block.goid != null ? [['Goroutines', 'goid ' + block.goid] as const] : []),
        ['Source record', 'CFG-01 / ' + block.id]
      ]}/>
      <div className="cfg-snippet">
        <h4>Recovered pseudocode</h4>
        <pre>{block.pseudo}</pre>
      </div>
      <a className="btn primary detail-action cfg-process-link" href={href('workload', { pid })}>View Process</a>
    </div>
  </section>;
}

export default function Cfg({ params }: { params: UrlParams }) {
  const { pod, container, process } = contextFor(params.pid) || contexts[0];
  const base = { pid: process.pid };
  const block = blocks.find(item => item.id === params.block) || blocks[0];
  const fn = params.empty === '1' && !params.fn ? undefined : functions.find(item => item.name === params.fn) || functions[0];
  const graphLink = href('cfg', { ...base, block: block.id });
  const codeLink = (name?: string) => href('cfg', { ...base, block: block.id, view: 'code', fn: name, empty: name ? null : 1 });
  const code = params.view === 'code';
  const supported = process.pid === 18420;
  if (code && supported) {
    return <RecoveredCode processName={process.name} fn={fn} codeLink={codeLink} graphLink={graphLink}/>;
  }

  return <div className="cfg-screen">
    <Title sub={[pod.name, container.name, process.name + ' (PID ' + process.pid + ')'].join(' / ')}
      end={supported && <a className="btn primary cfg-code-link" href={codeLink(functions[0].name)}>
        <img src={codeIcon} width="17" height="17" alt=""/>View Pseudocode
      </a>}>
      {code ? 'Recovered Pseudocode' : 'CFG'}
    </Title>
    {supported ? <div className="cfg-layout">
      <ControlFlow process={process} selected={block} select={id => go('cfg', { ...base, block: id })}/>
      <BlockDetails block={block} pid={process.pid} codeLink={codeLink}/>
    </div> : <section className="panel">
      <PanelHead title={process.name}/>
      <Empty>No function blocks were recovered for this process in the demo capture.</Empty>
      <div className="pad"><BackLink to={href('workload', base)}>View Process</BackLink></div>
    </section>}
  </div>;
}
