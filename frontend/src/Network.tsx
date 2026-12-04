import React from 'react';
import { ArrowRight, ChevronRight, X } from 'lucide-react';
import { contexts, contextFor, sockets, scopes, evidenceById, type DemoEvidence, type DemoScope } from './data';
import { labSockets, peerNames, type DemoNetworkSocket } from './networkData';
import NetworkEvidence from './NetworkEvidence';
import { href, go, Title, PanelHead, Pager, Empty, Facts, BackLink, type Fact } from './ui';
import type { RouteParams, UrlParams } from './routeTypes';
import './Network.css';

type NetworkLink = (params: RouteParams) => string;
type SocketViewProps = { params: UrlParams; rows: DemoNetworkSocket[]; link: NetworkLink; evidenceHref: string };
type EvidenceEntry = DemoNetworkSocket | (Pick<DemoEvidence, 'id' | 'pod' | 'type' | 'name'> & Partial<DemoEvidence>);

const networkLink = (params?: RouteParams) => href('network', params);
function groupBy<Row, Key>(rows: readonly Row[], getKey: (row: Row) => Key) {
  const groups = new Map<Key, Row[]>();
  for (const row of rows) {
    const key = getKey(row);
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return groups;
}

export function Evidence({ id, entry, back }: { id?: string; entry?: EvidenceEntry; back: string }) {
  const item: EvidenceEntry | undefined = entry || evidenceById(id);
  if (!item) return <section className="panel"><Empty>The selected evidence could not be found.</Empty><div className="pad"><BackLink to={back}>Back to list</BackLink></div></section>;

  const ctx = contextFor(item.pid);
  const isSocket = 'peer' in item;
  const isFile = !isSocket && item.tab === 'files';
  const fields: Fact[] = isSocket
    ? [['Protocol', 'TCP'], ['Local address', item.local], ['Peer address', item.peer], ['Socket state', item.state],
      ['Receive / send queue', item.rx + ' B / ' + item.tx + ' B'], ['Network scope', scopes.find(scope => scope.id === item.scope)?.label]]
    : [['Observation type', item.type], ['Observed value', item.name], [isFile ? 'Evidence source' : 'Evidence source', item.source], ['Details', item.detail]];
  if (isSocket && item.fd != null) fields.push(['File descriptor', 'FD ' + item.fd]);
  return <>
    <Title end={<BackLink to={back}>Back</BackLink>}>{isFile ? 'File Evidence' : 'Evidence source'}</Title>
    <section className="panel evidence-panel">
      <PanelHead title={isSocket ? item.peer : item.name} sub={item.id + ' / K-024'}/>
      <div className="pad">
        <Facts items={[...fields, ['Pod', item.pod], ['Process', ctx ? ctx.process.name + ' / PID ' + ctx.process.pid : 'Unknown owner']]}/>
        {ctx && <a className="btn" href={href('workload', { pid: item.pid })}>View owning process <ArrowRight size={15}/></a>}
      </div>
    </section>
  </>;
}

function ScopeBar({ rows, max = rows.length }: { rows: DemoNetworkSocket[]; max?: number }) {
  return <div className="bar network-bar" aria-hidden="true">
    {scopes.map(scope => {
      const count = rows.filter(row => row.scope === scope.id).length;
      return count > 0 && <i key={scope.id} className={scope.color} style={{ width: 100 * count / max + '%' }}/>;
    })}
  </div>;
}

function ScopeSummary({ rows, active, scopeLink }: {
  rows: DemoNetworkSocket[]; active?: string; scopeLink: (scope?: DemoScope) => string;
}) {
  return <section className="panel network-scope" aria-label="Network scope">
    <div className="network-scope-heading">
      <h2>Network scope</h2><small className="mono">TCP / ESTABLISHED</small>
      <span className="network-scope-total"><b>{rows.length}</b> total sockets</span>
    </div>
    <ScopeBar rows={rows}/>
    <div className="network-scopes">
      {scopes.map(({ id, label, color }) => {
        const count = rows.filter(row => row.scope === id).length;
        const percent = rows.length ? 100 * count / rows.length : 0;
        return <a key={id} className={color} aria-current={active === id ? 'true' : undefined}
          href={scopeLink(active === id ? undefined : id)}>
          <span><i className="dot" aria-hidden="true"/>{label}</span>
          <small className="mono">{count} / {percent.toFixed(1)}%</small>
        </a>;
      })}
    </div>
  </section>;
}

function Statistics({ params, rows, link, evidenceHref, legacy }: SocketViewProps & { legacy: boolean }) {
  const scoped = rows.filter(row => !params.scope || params.scope === row.scope);
  const podGroups = [...groupBy(scoped, row => row.pod)];
  const largestPod = Math.max(1, ...podGroups.map(([, items]) => items.length));
  const selectedRows = scoped.filter(row => !params.pod || params.pod === row.pod);
  const peers = [...groupBy(selectedRows, row => row.peer)].sort(([addressA, socketsA], [addressB, socketsB]) => {
    const externalA = Number(socketsA[0].scope === 'external');
    const externalB = Number(socketsB[0].scope === 'external');
    return socketsB.length - socketsA.length || externalB - externalA || addressA.localeCompare(addressB, 'en', { numeric: true });
  });
  const size = 5;
  const page = Math.max(1, Math.min(Number.parseInt(params.p ?? '', 10) || 1, Math.ceil(peers.length / size)));
  const scopeLink = (scope?: DemoScope) => {
    const hasMatchingPod = rows.some(row => row.pod === params.pod && (!scope || scope === row.scope));
    const pod = legacy || hasMatchingPod ? params.pod : undefined;
    return link({ scope, pod, p: undefined });
  };
  return <>
    <Title end={<div className="network-actions">
      {(params.scope || params.pod || params.pid) && <a className="btn" href={networkLink()}>Show all</a>}
      <a className="btn" href={evidenceHref}>Evidence</a>
    </div>}>Network</Title>
    <ScopeSummary rows={rows} active={params.scope} scopeLink={scopeLink}/>
    <div className="equal-grid network-overview-grid">
      <section className="panel">
        <PanelHead title="Network scope by pod" sub="ESTABLISHED" end={params.pod &&
          <a className="btn" href={link({ pod: undefined, p: undefined })}>All pods</a>}/>
        <div className="network-list-heading network-pod-columns"><span>Pod / namespace</span><span>Network scope</span><span>Sockets</span></div>
        {podGroups.map(([pod, items]) => <a key={pod} className="network-overview-row network-pod-columns"
          aria-current={params.pod === pod ? 'true' : undefined} href={link({ pod: params.pod === pod ? undefined : pod, p: undefined })}>
          <span>{pod}{pod !== 'UNKNOWN' && <small className="mono">{items[0].namespace || 'commerce'}</small>}</span>
          <ScopeBar rows={items} max={largestPod}/>
          <span className="network-count mono">{items.length}<ChevronRight size={15}/></span>
        </a>)}
        {!podGroups.length && <div className="network-overview-empty">0 sockets</div>}
      </section>
      <section className="panel">
        <PanelHead title="Top peers" end={<small>{selectedRows.length} sockets</small>}/>
        <div className="network-list-heading network-peer-columns"><span>Peer IP:port</span><span/><span>Socket count</span></div>
        {peers.slice((page - 1) * size, page * size).map(([peer, items]) => {
          const color = scopes.find(scope => scope.id === items[0].scope)?.color || 'gray';
          return <a key={peer} className="network-overview-row network-peer-columns" href={link({ view: 'peer', peer, p: page })}>
            <span className="network-address mono"><i className={'dot ' + color} aria-hidden="true"/>{peer}</span>
            <ScopeBar rows={items} max={peers[0][1].length}/>
            <span className="network-count mono">{items.length}<ChevronRight size={15}/></span>
          </a>;
        })}
        {peers.length ? <Pager dragSelector=".network-overview-row, .network-list-heading" page={page}
          total={peers.length} size={size} onChange={p => go('network', { ...params, p })}/>
          : <div className="network-overview-empty">0 peers</div>}
      </section>
    </div>
    <footer className="network-source mono">api-usage-lab / memory-net-lab</footer>
  </>;
}

function PeerSockets({ params, rows, link, evidenceHref }: SocketViewProps) {
  const records = rows.filter(row => row.peer === params.peer &&
    (!params.pod || row.pod === params.pod) && (!params.scope || row.scope === params.scope))
    .sort((a, b) => (a.number ?? 0) - (b.number ?? 0));
  const color = scopes.find(scope => scope.id === records[0]?.scope)?.color || 'gray';
  const peerName = peerNames.get(params.peer ?? '');
  return <>
    <Title end={<div className="network-actions network-peer-actions">
      <a className="btn" href={link({ view: undefined, peer: undefined })}>Back to statistics</a>
      <a className="btn" href={evidenceHref}>Evidence</a>
    </div>}>Network</Title>
    <section className="panel network-peer-summary">
      <div>
        <small>Peer address</small>
        <div className="network-address mono"><i className={'dot ' + color} aria-hidden="true"/><span>{params.peer}</span></div>
        {peerName && <p className="network-peer-name mono">{peerName}</p>}
      </div>
      <span className="network-scope-total"><b>{records.length}</b> sockets</span>
    </section>
    <section className="panel network-linked">
      <PanelHead title="Linked sockets" sub="TCP / ESTABLISHED"/>
      <div className="table-wrap"><table className="network-linked-table">
        <thead><tr>{['Sockets', 'Local IP:port', 'Owning pod', 'PID', 'FD', 'conntrack', 'Translated destination'].map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
        <tbody>{records.map(row => <tr key={row.id}>
          <td><a href={link({ view: undefined, tab: 'sockets', selected: row.id, p: undefined,
            kind: row.scope === 'external' ? 'external' : undefined })}>{row.number ? '#' + row.number : row.id}</a></td>
          <td>{row.local}</td>
          <td className="network-linked-pod">{row.pod}</td>
          <td>{row.pid ?? '—'}</td>
          <td>{row.fd ?? '—'}</td>
          <td>{row.conntrack?.replace(/^CT /, '') ?? '—'}</td>
          <td className={row.nat ? 'blue' : undefined}>{row.nat ?? '—'}</td>
        </tr>)}</tbody>
      </table></div>
      {!records.length && <Empty>No linked sockets match these filters.</Empty>}
      <footer className="network-source mono">api-usage-lab / memory-net-lab</footer>
    </section>
  </>;
}

export default function Network({ params }: { params: UrlParams }) {
  const link: NetworkLink = changes => networkLink({ ...params, ...changes });
  const pid = contextFor(params.pid)?.process.pid;
  const legacy = Boolean(params.pid || contexts.some(ctx => ctx.pod.name === params.pod));
  const rows: DemoNetworkSocket[] = (legacy ? sockets : labSockets).filter(row => !params.pid || row.pid === pid);
  const evidenceHref = link({ view: undefined, tab: 'evidence', scope: undefined, peer: undefined,
    pod: legacy ? params.pod : undefined, p: undefined, selected: undefined, kind: undefined });
  if (params.record) return <Evidence id={params.record} back={link({ record: undefined })}/>;

  const inStatistics = !params.tab || params.tab === 'overview';
  return <div className="network-screen">
    {params.pid && <div className="network-context">
      <a className="chip" href={link({ pid: undefined, selected: undefined, p: undefined })}>PID {pid ?? params.pid}<X size={12}/><span className="network-sr-only">Clear filters</span></a>
    </div>}
    {params.view === 'peer' && params.peer ? <PeerSockets params={params} rows={rows} link={link} evidenceHref={evidenceHref}/>
      : inStatistics ? <Statistics params={params} rows={rows} link={link} evidenceHref={evidenceHref} legacy={legacy}/>
      : <NetworkEvidence params={params} sockets={rows} legacy={legacy} link={link}/>}
  </div>;
}
