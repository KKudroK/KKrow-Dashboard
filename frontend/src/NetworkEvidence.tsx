import React, { type ReactNode } from 'react';
import { contextFor, otherEvidence } from './data';
import { arpSamples, callSamples, captureTotals, diffSamples, sessionSamples, socketSamples, timeWaitSamples, type DemoNetworkSocket } from './networkData';
import { Empty, Facts, Metrics, Pager, PanelHead, Title, href, type Fact, type Metric } from './ui';
import type { RouteParams, UrlParams } from './routeTypes';
import NetworkEvidenceOverview, { DataSource, MiniBars, evidenceSections, type Bar, type EvidenceSection } from './NetworkEvidenceOverview';
import { metricHelp, panelHelp } from './NetworkEvidenceHelp';
import HelpTip from './live/HelpTip';

const tabs = [['evidence', 'Overview'] as const, ...evidenceSections.map(([id, label]) => [id, label] as const)];
const categories = [['tcp', 'TCP sockets'], ['time-wait', 'TIME_WAIT'], ['conntrack', 'conntrack'], ['external', 'External candidate']] as const;

type EvidenceTab = 'evidence' | EvidenceSection;
type SocketCategory = (typeof categories)[number][0];
type NetworkLink = (params: RouteParams) => string;
type TabLink = (tab: EvidenceTab, extras?: RouteParams) => string;
type RecordAction = { title: string; href: string; primary?: boolean };
type RecordModel<Row> = {
  title: string;
  source: string;
  detailTitle: string;
  columns: readonly string[];
  cells: (row: Row) => ReactNode[];
  rowLabel?: (row: Row) => string | undefined;
  metrics: readonly Metric[];
  bars?: readonly Bar[];
  tableLabel?: string;
  detail?: {
    title: string;
    sub?: string;
    fields: readonly Fact[];
    action?: RecordAction;
    secondaryAction?: RecordAction;
  };
};

const bytes = (value?: number) => value == null ? '—' : value.toLocaleString('en-US') + ' B';
const shown = (value: ReactNode) => value == null || value === '' ? '—' : value;
const socketName = (row: DemoNetworkSocket) => row.number ? 'Socket #' + row.number : row.id;
function processName(row: Pick<DemoNetworkSocket, 'pid' | 'process'>) {
  if (!row.pid) return '—';
  const name = row.process || contextFor(row.pid)?.process.name;
  return [name, 'PID ' + row.pid].filter(Boolean).join(' / ');
}
const captureMetrics: Metric[] = [
  ['TCP sockets', captureTotals.tcp], ['TIME_WAIT', captureTotals.timeWait], ['conntrack', captureTotals.conntrack], ['ARP', captureTotals.arp]
];

function socketCategory(kind: Exclude<SocketCategory, 'tcp'>, selected: DemoNetworkSocket | undefined, setTab: TabLink):
  Omit<RecordModel<DemoNetworkSocket>, 'title' | 'metrics'> {
  const evidence = { title: 'Evidence source', href: setTab('evidence') };
  const endpoints: Fact[] = selected ? [['Local address', selected.local], ['Peer address', selected.peer]] : [];

  if (kind === 'time-wait') return {
    source: 'memory-net-lab / kernel_timewait_sockets', detailTitle: 'TIME_WAIT Detail',
    columns: ['Local address', 'Peer address', 'Record'], cells: row => [row.local, row.peer, '#' + row.number],
    detail: selected && {
      title: 'TIME_WAIT #' + selected.number, sub: 'kernel_timewait_sockets',
      fields: [...endpoints, ['netns', selected.netns], ['Kernel address', selected.address]], action: evidence
    }
  };
  if (kind === 'conntrack') {
    const number = (row: DemoNetworkSocket) => row.conntrack?.replace(/^CT /, '') ?? '—';
    return {
      source: 'memory-net-lab / kernel_conntrack', detailTitle: 'Conntrack Detail',
      columns: ['Original destination', 'Translated destination', 'conntrack'],
      cells: row => [row.peer, row.nat, number(row)],
      rowLabel: row => 'Conntrack ' + number(row),
      detail: selected && {
        title: 'Conntrack ' + number(selected), sub: 'TCP / zone 0',
        fields: [['Original source', selected.local], ['Original destination', selected.peer], ['Reply source', selected.nat],
          ['Reply destination', selected.local], ['Status bits', 430]],
        action: { title: 'View matching socket', primary: true, href: setTab('sockets', { selected: selected.id }) }
      }
    };
  }
  return {
    source: 'memory-net-lab / external candidates', detailTitle: 'Candidate Detail',
    columns: ['Local address', 'Peer address', 'Sockets'],
    cells: row => [row.local, row.peer, row.number ? '#' + row.number : row.id],
    detail: selected && {
      title: socketName(selected), sub: 'TCP / ' + selected.state,
      fields: [...endpoints, ['Owning process', selected.pid ? processName(selected) : 'UNKNOWN'], ['netns', selected.netns]],
      action: evidence
    }
  };
}

function socketView(tab: 'sockets' | 'queues', kind: SocketCategory, items: DemoNetworkSocket[],
  selected: DemoNetworkSocket | undefined, setTab: TabLink, legacy: boolean, hasFilter: boolean, link: NetworkLink): RecordModel<DemoNetworkSocket> {
  const queues = tab === 'queues';
  const metrics: Metric[] = legacy ? [['TCP sockets', items.length], ['Displayed records', items.length]] : captureMetrics;
  if (!queues && kind !== 'tcp') return {
    title: 'Socket Records', metrics, ...socketCategory(kind, selected, setTab)
  };

  const totalBytes = (key: 'rx' | 'tx' | 'unacked') => items.reduce((total, row) => total + (row[key] || 0), 0);
  const bars: Bar[] = [['Unread', totalBytes('rx')], ['Unsent', totalBytes('tx')], ['Unacknowledged', totalBytes('unacked')]];
  return {
    title: queues ? 'TCP Queues' : 'Socket Records',
    source: legacy ? 'K-024' : hasFilter ? 'memory-net-lab' : 'rrudrok-api/retained / fixture',
    detailTitle: queues ? 'Queue Detail' : 'Socket Detail',
    columns: queues ? ['Socket / FD', 'Local port', 'Unread', 'Unsent', 'Unacked']
      : ['Local address', 'Peer address', 'FD', 'State'],
    cells: row => queues ? [socketName(row) + (row.fd ? ' / FD ' + row.fd : ''), row.local.split(':').at(-1), bytes(row.rx), bytes(row.tx), bytes(row.unacked)]
      : [row.local, row.peer, row.fd, row.state],
    metrics: queues ? [['Peer sockets', items.length], ['Unread receive data', bytes(bars[0][1])], ['Unsent', bytes(bars[1][1])], ['Unacknowledged', bytes(bars[2][1])]]
      : metrics,
    bars: queues ? bars.map(([label, value]) => [label, value, bytes(value)]) : undefined,
    detail: selected && {
      title: queues && selected.fd ? socketName(selected) + ' / FD ' + selected.fd : socketName(selected),
      sub: queues ? selected.local + ' → ' + selected.peer : [selected.process, selected.pid && 'PID ' + selected.pid].filter(Boolean).join(' / ') || selected.state,
      fields: queues ? [['Owning process', processName(selected)], ['Unread receive data', bytes(selected.rx)], ['Unsent', bytes(selected.tx)],
        ['Unacknowledged', bytes(selected.unacked)], ['Recovered bytes', selected.fd ? '0 B' : '—'], ['Payload', 'not_captured']]
        : [['Local address', selected.local], ['Peer address', selected.peer], ['File descriptor', selected.fd && 'FD ' + selected.fd],
          ['Socket address', selected.address], ['netns', selected.netns], ['conntrack', selected.conntrack]],
      secondaryAction: legacy ? { title: 'View evidence', href: link({ selected: selected.id, record: selected.id }) } : undefined,
      action: { title: queues ? 'View socket' : 'View TCP queues', primary: true,
        href: setTab(queues ? 'sockets' : 'queues', { selected: selected.id,
          kind: queues && selected.scope === 'external' ? 'external' : undefined }) }
    }
  };
}

function labViews(setTab: TabLink) {
  const totals = captureTotals;
  const evidence = { title: 'Evidence source', href: setTab('evidence') };
  return {
    arp: (selected: (typeof arpSamples)[number] | undefined): RecordModel<(typeof arpSamples)[number]> => ({
      title: 'ARP Neighbors', source: 'memory-net-lab / kernel_arp_neighbors', detailTitle: 'Neighbor Detail',
      columns: ['IP address', 'MAC address', 'Interface', 'State'], cells: row => [row.name, row.mac, row.device, row.state],
      metrics: [['ARP', totals.arp], ['REACHABLE', totals.reachable], ['STALE', totals.stale], ['PERMANENT', totals.permanent]],
      bars: [['REACHABLE', totals.reachable], ['STALE', totals.stale], ['PERMANENT', totals.permanent]],
      detail: selected && { title: selected.name, sub: 'ARP / neighbor #' + selected.number,
        fields: [['MAC address', selected.mac], ['Interface', selected.device], ['State', selected.state], ['Node', 'memory-net-lab']], action: evidence }
    }),
    sessions: (selected: (typeof sessionSamples)[number] | undefined): RecordModel<(typeof sessionSamples)[number]> => ({
      title: 'HTTP & TLS Sessions', source: 'api-usage-lab / session_buffers', detailTitle: 'Session Detail',
      columns: ['Pod', 'Evidence source', 'Protocol', 'Size'], cells: row => [row.name, row.source, row.protocol, bytes(row.bytes)],
      metrics: [['Session buffers', totals.sessions], ['HTTPS', totals.https], ['HTTP', totals.http], ['wire_payload', totals.wire]],
      bars: [['With an address', totals.withAddress], ['Memory evidence only', totals.memoryOnly]],
      detail: selected && { title: selected.name, sub: selected.record,
        fields: [['Process', processName(selected.socket ?? selected)], ['FD', selected.socket?.fd], ['Host', selected.host],
          selected.runtime ? ['Runtime type', selected.runtime] : ['HTTP method', selected.method],
          ['Buffer size', bytes(selected.bytes)], ['Evidence source', selected.source]],
        action: selected.socket ? { title: 'View linked socket', href: setTab('sockets', {
          selected: selected.socket.id, scope: undefined, pod: undefined, peer: undefined
        }), primary: true } : evidence }
    }),
    unix: (selected: (typeof callSamples)[number] | undefined): RecordModel<(typeof callSamples)[number]> => ({
      title: 'Unix & CRI', source: 'control-socket-lab / control_socket_calls', detailTitle: 'Call Detail',
      columns: ['RPC method', 'Recovery state', 'gRPC status', 'Exit code'], cells: row => [row.name, row.state, row.grpc, row.exit],
      rowLabel: row => row.name === 'ExecSync' ? row.name + ' / exit code ' + row.exit : undefined,
      metrics: [['Control socket connections', totals.controlConnections], ['CRI calls', callSamples.length],
        ['Fully recovered', callSamples.filter(row => row.state === 'complete').length], ['Partially recovered', callSamples.filter(row => row.state === 'partial').length]],
      tableLabel: 'Recovered CRI calls',
      detail: selected && { title: selected.title || selected.name, sub: 'control-socket-lab / HTTP/2 stream ' + selected.stream,
        fields: [['Unix path', selected.path], ['gRPC status', selected.grpc], ['Exit code', selected.exit],
          ['Recovery state', selected.state], ['Evidence fragments', selected.fragments], ['Target pod', selected.pod]], action: evidence }
    }),
    diff: (selected: (typeof diffSamples)[number] | undefined): RecordModel<(typeof diffSamples)[number]> => {
      const compare = selected || diffSamples[0];
      return {
        title: 'Pod Diff', source: 'api-usage-lab / namespace: rrudrok-api', detailTitle: 'Difference Detail',
        columns: ['Comparison pod', 'retained', 'Peer', 'Total'], cells: row => [row.name, row.baseline, row.compared, row.baseline + row.compared],
        metrics: [['Baseline pod', 'retained'], ['Comparison pod', compare.name], ['Baseline', compare.baseline], ['Peer', compare.compared]],
        bars: [['retained', compare.baseline], [compare.name, compare.compared]],
        detail: selected && { title: 'retained / ' + compare.name, sub: 'rrudrok-api / network_diffs',
          fields: [['retained', compare.baseline], ['outbound_http_client', 3], ['tls_egress_chain', 8], [compare.name, compare.compared],
            ...(compare.tlsChainCount ? [['tls_egress_chain', compare.tlsChainCount, 'compared-tls-chain'] as const] : [])], action: evidence }
      };
    }
  };
}

function Records<Row extends { id: string }>({ model, rows, total, selected, select, page, size, link, categories: options, kind, provenance, titleHelp }: {
  model: RecordModel<Row>; rows: readonly Row[]; total: number; selected?: Row; select: (id: string) => string;
  page: number; size: number; link: NetworkLink; categories?: typeof categories; kind: SocketCategory; provenance: string; titleHelp?: string;
}) {
  return <div className="network-evidence-grid">
    <section className="panel">
      <PanelHead title={<>{model.title}{titleHelp && <HelpTip lang="ko" text={titleHelp}/>}</>} sub={model.source}/>
      <div className="network-records">
        {options && <nav className="network-categories" aria-label="Socket record types">
          {options.map(([id, label]) => <a key={id} className="btn" aria-current={kind === id ? 'true' : undefined}
            href={link({ kind: id, selected: undefined, p: undefined })}>{label}</a>)}
        </nav>}
        {model.bars && <MiniBars items={model.bars}/>}
        {model.tableLabel && <h3 className="network-table-label">{model.tableLabel}</h3>}
        <div className="table-wrap"><table className="network-record-table">
          <thead><tr>{model.columns.map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
          <tbody>{rows.map(row => {
            const [first, ...rest] = model.cells(row);
            return <tr key={row.id} className={row === selected ? 'network-selected' : undefined}>
              <td><a href={select(row.id)} aria-label={model.rowLabel?.(row)} aria-current={row === selected ? 'true' : undefined}>{shown(first)}</a></td>
              {rest.map((value, index) => <td key={index}>{shown(value)}</td>)}
            </tr>;
          })}</tbody>
        </table></div>
        {!rows.length && <Empty>No records match the selected filters.</Empty>}
      </div>
      {total > size && <Pager dragSelector=".table-wrap, .panel-head" page={page} total={total} size={size}
        onChange={p => { window.location.hash = link({ p, selected: undefined }); }}/>}
      <DataSource>{provenance}</DataSource>
    </section>
    <section className="panel">
      <PanelHead title={model.detailTitle}/>
      {model.detail ? <div className="network-detail">
        <h3>{model.detail.title}</h3>
        {model.detail.sub && <p className="mono">{model.detail.sub}</p>}
        <Facts items={model.detail.fields.map(([label, value, key]): Fact => [label, shown(value), key])}/>
        {(model.detail.action || model.detail.secondaryAction) && <div className="network-detail-actions">
          {[model.detail.secondaryAction, model.detail.action].filter(action => action !== undefined).map(action =>
            <a key={action.title} className={'btn' + (action.primary ? ' primary' : '')} href={action.href}>{action.title}</a>)}
        </div>}
      </div> : <Empty>No details available.</Empty>}
    </section>
  </div>;
}

export default function NetworkEvidence({ params, sockets, legacy, link }: {
  params: UrlParams; sockets: DemoNetworkSocket[]; legacy: boolean; link: NetworkLink;
}) {
  const tab = tabs.find(([id]) => id === params.tab)?.[0] || 'evidence';
  const kind = categories.find(([id]) => id === params.kind)?.[0] || 'tcp';
  const setTab: TabLink = (tab, extras) => link({ tab, kind: undefined, selected: undefined, p: undefined, ...extras });
  const commonMetrics: Metric[] = legacy ? [['TCP sockets', sockets.length], ['ARP', otherEvidence.filter(row => row.tab === 'arp').length]] : captureMetrics;
  const heading = <Title end={<nav className="tabs network-tabs" aria-label="Evidence tabs">
    {tabs.map(([id, label]) => <a key={id} className={tab === id ? 'active' : undefined} href={setTab(id)}
      aria-current={tab === id ? 'page' : undefined}>{label}</a>)}
  </nav>}>{tab === 'evidence' ? 'Evidence source' : 'Network'}</Title>;
  if (tab === 'evidence') {
    const tcpCount = legacy ? sockets.length : captureTotals.tcp;
    const source = legacy ? 'K-024' : 'memory-net-lab';
    return <>{heading}<Metrics items={commonMetrics}/>
      <NetworkEvidenceOverview source={source} stateSource={legacy ? source : 'api-usage-lab'} nodes={source}
        tcpCount={tcpCount} tcpStates={{ ESTABLISHED: sockets.length, LISTEN: Math.max(0, tcpCount - sockets.length) }}
        sectionLink={setTab} indicatorsLink={href('indicators', { view: legacy ? undefined : 'local' })}/>
    </>;
  }

  function renderRows<Row extends { id: string }>(items: readonly Row[], buildModel: (selected: Row | undefined, page: number) => RecordModel<Row>) {
    const size = 8;
    const selectedIndex = items.findIndex(row => row.id === params.selected);
    const page = Math.max(1, Math.min(Number.parseInt(params.p ?? '', 10) || Math.floor(selectedIndex / size) + 1, Math.ceil(items.length / size)));
    const rows = items.slice((page - 1) * size, page * size);
    const selected = rows.find(row => row.id === params.selected) || rows[0];
    const model = buildModel(selected, page);
    const titleHelp = tab === 'arp' || tab === 'sessions' || tab === 'unix' ? panelHelp[tab] : undefined;
    return <>{heading}<Metrics items={model.metrics} labelExtra={titleHelp || tab === 'queues' ? metricHelp : undefined}/>
      <Records model={model} rows={rows} total={items.length} selected={selected} select={id => link({ selected: id, p: page })}
        page={page} size={size} link={link} categories={tab === 'sockets' ? categories : undefined} kind={kind} titleHelp={titleHelp}
        provenance={legacy ? 'K-024 / sample records' : tab === 'unix' ? 'control-socket-lab / analysis-verified' : 'api-usage-lab / analysis-verified'}/>
    </>;
  }

  if (tab === 'sockets' || tab === 'queues') {
    const hasFilter = Boolean(params.peer || params.pod || params.scope);
    const matchesFilter = (row: DemoNetworkSocket) => (!params.pod || row.pod === params.pod) &&
      (!params.peer || row.peer === params.peer) && (!params.scope || row.scope === params.scope);
    const scoped = sockets.filter(matchesFilter);
    const base = legacy || hasFilter ? scoped : socketSamples;
    const items = kind === 'external' ? scoped.filter(row => row.scope === 'external').sort((a, b) => (a.number ?? 0) - (b.number ?? 0))
      : tab === 'queues' || kind === 'tcp' ? base
      : kind === 'time-wait' ? (legacy ? [] : timeWaitSamples.filter(matchesFilter))
      : base.filter(row => row.conntrack);
    return renderRows(items, selected => socketView(tab, kind, items, selected, setTab, legacy, hasFilter, link));
  }
  if (legacy) {
    const title = evidenceSections.find(([id]) => id === tab)?.[2] ?? 'Evidence source';
    const pid = contextFor(params.pid)?.process.pid;
    const items = otherEvidence.filter(row => row.tab === tab &&
      (!params.pid || (pid !== undefined && row.pid === pid)) && (!params.pod || row.pod === params.pod));
    return renderRows(items, (selected, page) => ({
      title, source: 'K-024', detailTitle: 'Record Detail', columns: ['Observed value', 'Type', 'Pod'],
      cells: row => [row.name, row.type, row.pod], metrics: [['Record', items.length]],
      detail: selected && { title: selected.name, sub: selected.id,
        fields: [['Observation type', selected.type], ['Evidence source', selected.source], ['Details', selected.detail]],
        action: { title: 'Evidence source', href: link({ record: selected.id, selected: selected.id, p: page }) } }
    }));
  }

  const views = labViews(setTab);
  switch (tab) {
    case 'arp': return renderRows(arpSamples, views.arp);
    case 'sessions': return renderRows(sessionSamples, views.sessions);
    case 'unix': return renderRows(callSamples, views.unix);
    case 'diff': return renderRows(diffSamples, views.diff);
  }
}
