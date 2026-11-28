import React from 'react';
import { Activity, ChevronRight, CircleDot, Database, GitFork, Link2, Network as NetworkIcon } from 'lucide-react';
import { contextFor, otherEvidence } from './data';
import { arpSamples, callSamples, captureTotals, diffSamples, sessionSamples, socketSamples, timeWaitSamples } from './networkData';
import { Empty, Facts, Metrics, Pager, PanelHead, Title, href } from './ui';

const tabs = [
  ['evidence', 'Overview'], ['sockets', 'Sockets'], ['queues', 'TCP Queues'],
  ['arp', 'ARP'], ['sessions', 'HTTP / TLS'], ['unix', 'Unix / CRI'], ['diff', 'Pod Diff']
];
const categories = [['tcp', 'TCP 소켓'], ['time-wait', 'TIME_WAIT'], ['conntrack', 'conntrack'], ['external', '외부 후보']];
const explorer = [
  ['sockets', 'Socket Records', Database], ['queues', 'TCP Queues', Activity], ['arp', 'ARP Neighbors', CircleDot],
  ['sessions', 'HTTP & TLS Sessions', NetworkIcon], ['unix', 'Unix & CRI', Link2], ['diff', 'Pod Diff', GitFork]
];
const tones = ['blue', 'purple', 'amber'];
const bytes = value => value == null ? '—' : value.toLocaleString('en-US') + ' B';
const shown = value => value == null || value === '' ? '—' : value;
const socketName = row => row.number ? 'Socket #' + row.number : row.id;
function processName(row) {
  if (!row.pid) return '—';
  const name = row.process || contextFor(row.pid)?.process.name;
  return [name, 'PID ' + row.pid].filter(Boolean).join(' / ');
}
const captureMetrics = [
  ['TCP 소켓', captureTotals.tcp], ['TIME_WAIT', captureTotals.timeWait], ['conntrack', captureTotals.conntrack], ['ARP', captureTotals.arp]
];

function DataSource({ children }) {
  return <footer className="network-card-source mono"><Database size={16} aria-hidden="true"/>{children}</footer>;
}

function MiniBars({ items, max = Math.max(1, ...items.map(([, value]) => value)) }) {
  return <div className="network-mini-bars" style={{ '--bars': items.length }}>
    {items.map(([label, value, display], index) => <div key={label} className={tones[index]}>
      <div><span>{label}</span><b className="mono">{display ?? value}</b></div>
      <div className="bar" aria-hidden="true"><i style={{ width: 100 * value / max + '%' }}/></div>
    </div>)}
  </div>;
}

function EvidenceHome({ setTab, legacy, sockets }) {
  const established = sockets.length;
  const listen = legacy ? 0 : captureTotals.tcp - established;
  return <div className="network-evidence-grid">
    <section className="panel">
      <PanelHead title="Evidence Explorer" sub={legacy ? 'K-024' : 'memory-net-lab'}/>
      <div className="network-explorer">
        {explorer.map(([id, label, Icon]) => <a key={id} href={setTab(id)}>
          <Icon size={17} aria-hidden="true"/>{label}<ChevronRight size={15} aria-hidden="true"/>
        </a>)}
      </div>
      <DataSource>{legacy ? 'K-024' : 'memory-net-lab'}</DataSource>
    </section>
    <section className="panel">
      <PanelHead title="TCP State Distribution" sub={legacy ? 'K-024' : 'api-usage-lab'}/>
      <div className="network-detail">
        <h3>TCP 상태</h3><p className="mono">{established + listen} sockets</p>
        <div className="network-state-bars">
          <MiniBars items={[[ 'ESTABLISHED', established ], [ 'LISTEN', listen ]]} max={Math.max(1, established + listen)}/>
        </div>
        <Facts items={[[ '수집 노드', legacy ? 'K-024' : 'memory-net-lab' ]]}/>
        <div className="network-detail-actions">
          <a className="btn" href={href('indicators', { view: legacy ? undefined : 'local' })}>이 덤프의 지표 보기</a>
          <a className="btn primary" href={setTab('sockets')}>소켓 레코드 열기</a>
        </div>
      </div>
    </section>
  </div>;
}

function socketCategory(kind, selected, setTab) {
  const evidence = { title: 'Evidence', href: setTab('evidence') };
  const endpoints = selected ? [['로컬 주소', selected.local], ['상대 주소', selected.peer]] : [];

  if (kind === 'time-wait') return {
    source: 'memory-net-lab / kernel_timewait_sockets', detailTitle: 'TIME_WAIT Detail',
    columns: ['로컬 주소', '상대 주소', '레코드'], cells: row => [row.local, row.peer, '#' + row.number],
    detail: selected && {
      title: 'TIME_WAIT #' + selected.number, sub: 'kernel_timewait_sockets',
      fields: [...endpoints, ['netns', selected.netns], ['커널 주소', selected.address]], action: evidence
    }
  };
  if (kind === 'conntrack') return {
    source: 'memory-net-lab / kernel_conntrack', detailTitle: 'Conntrack Detail',
    columns: ['원본 목적지', '변환 목적지', 'conntrack'],
    cells: row => [row.peer, row.nat, row.conntrack.replace(/^CT /, '')],
    rowLabel: row => 'Conntrack ' + row.conntrack.replace(/^CT /, ''),
    detail: selected && {
      title: 'Conntrack ' + selected.conntrack.replace(/^CT /, ''), sub: 'TCP / zone 0',
      fields: [['원본 출발지', selected.local], ['원본 목적지', selected.peer], ['응답 출발지', selected.nat],
        ['응답 목적지', selected.local], ['상태 비트', 430]],
      action: { title: '대응 소켓 보기', primary: true, href: setTab('sockets', { selected: selected.id }) }
    }
  };
  return {
    source: 'memory-net-lab / external candidates', detailTitle: 'Candidate Detail',
    columns: ['로컬 주소', '상대 주소', '소켓'],
    cells: row => [row.local, row.peer, row.number ? '#' + row.number : row.id],
    detail: selected && {
      title: socketName(selected), sub: 'TCP / ' + selected.state,
      fields: [...endpoints, ['소유 프로세스', selected.pid ? processName(selected) : 'UNKNOWN'], ['netns', selected.netns]],
      action: evidence
    }
  };
}

function socketView(tab, kind, items, selected, setTab, legacy, hasFilter, link) {
  const queues = tab === 'queues';
  const metrics = legacy ? [['TCP 소켓', items.length], ['표시 레코드', items.length]] : captureMetrics;
  if (!queues && kind !== 'tcp') return {
    title: 'Socket Records', metrics, ...socketCategory(kind, selected, setTab)
  };

  const totalBytes = key => items.reduce((total, row) => total + (row[key] || 0), 0);
  const bars = [['미열람', totalBytes('rx')], ['미송신', totalBytes('tx')], ['ACK 미수신', totalBytes('unacked')]];
  return {
    title: queues ? 'TCP Queues' : 'Socket Records',
    source: legacy ? 'K-024' : hasFilter ? 'memory-net-lab' : 'rrudrok-api/retained / fixture',
    detailTitle: queues ? 'Queue Detail' : 'Socket Detail',
    columns: queues ? ['소켓 / FD', '로컬 포트', '미열람', '미송신', '미확인']
      : ['로컬 주소', '상대 주소', 'FD', '상태'],
    cells: row => queues ? [socketName(row) + (row.fd ? ' / FD ' + row.fd : ''), row.local.split(':').at(-1), bytes(row.rx), bytes(row.tx), bytes(row.unacked)]
      : [row.local, row.peer, row.fd, row.state],
    metrics: queues ? [['피어 소켓', items.length], ['수신 미열람', bytes(bars[0][1])], ['미송신', bytes(bars[1][1])], ['ACK 미수신', bytes(bars[2][1])]]
      : metrics,
    bars: queues ? bars.map(([label, value]) => [label, value, bytes(value)]) : undefined,
    detail: selected && {
      title: queues && selected.fd ? socketName(selected) + ' / FD ' + selected.fd : socketName(selected),
      sub: queues ? selected.local + ' → ' + selected.peer : [selected.process, selected.pid && 'PID ' + selected.pid].filter(Boolean).join(' / ') || selected.state,
      fields: queues ? [['소유 프로세스', processName(selected)], ['수신 미열람', bytes(selected.rx)], ['미송신', bytes(selected.tx)],
        ['ACK 미수신', bytes(selected.unacked)], ['회수 바이트', selected.fd ? '0 B' : '—'], ['페이로드', 'not_captured']]
        : [['로컬 주소', selected.local], ['상대 주소', selected.peer], ['파일 디스크립터', selected.fd && 'FD ' + selected.fd],
          ['소켓 주소', selected.address], ['netns', selected.netns], ['conntrack', selected.conntrack]],
      secondaryAction: legacy && { title: '근거 보기', href: link({ selected: selected.id, record: selected.id }) },
      action: { title: queues ? '소켓 보기' : 'TCP 큐 보기', primary: true,
        href: setTab(queues ? 'sockets' : 'queues', { selected: selected.id,
          kind: queues && selected.scope === 'external' ? 'external' : undefined }) }
    }
  };
}

function labView(tab, selected, setTab) {
  const totals = captureTotals;
  const evidence = { title: 'Evidence', href: setTab('evidence') };
  const views = {
    arp: () => ({
      title: 'ARP Neighbors', source: 'memory-net-lab / kernel_arp_neighbors', detailTitle: 'Neighbor Detail',
      columns: ['IP 주소', 'MAC 주소', '인터페이스', '상태'], cells: row => [row.name, row.mac, row.device, row.state],
      metrics: [['ARP', totals.arp], ['REACHABLE', totals.reachable], ['STALE', totals.stale], ['PERMANENT', totals.permanent]],
      bars: [['REACHABLE', totals.reachable], ['STALE', totals.stale], ['PERMANENT', totals.permanent]],
      detail: selected && { title: selected.name, sub: 'ARP / neighbor #' + selected.number,
        fields: [['MAC 주소', selected.mac], ['인터페이스', selected.device], ['상태', selected.state], ['노드', 'memory-net-lab']], action: evidence }
    }),
    sessions: () => ({
      title: 'HTTP & TLS Sessions', source: 'api-usage-lab / session_buffers', detailTitle: 'Session Detail',
      columns: ['Pod', '근거 소스', '프로토콜', '크기'], cells: row => [row.name, row.source, row.protocol, bytes(row.bytes)],
      metrics: [['세션 버퍼', totals.sessions], ['HTTPS', totals.https], ['HTTP', totals.http], ['wire_payload', totals.wire]],
      bars: [['주소 있음', totals.withAddress], ['메모리 근거만', totals.memoryOnly]],
      detail: selected && { title: selected.name, sub: selected.record,
        fields: [['프로세스', processName(selected.socket ?? selected)], ['FD', selected.socket?.fd], ['호스트', selected.host],
          selected.runtime ? ['런타임 유형', selected.runtime] : ['HTTP 메서드', selected.method],
          ['버퍼 크기', bytes(selected.bytes)], ['근거 소스', selected.source]],
        action: selected.socket ? { title: '연결된 소켓 보기', href: setTab('sockets', {
          selected: selected.socket.id, scope: undefined, pod: undefined, peer: undefined
        }), primary: true } : evidence }
    }),
    unix: () => ({
      title: 'Unix & CRI', source: 'control-socket-lab / control_socket_calls', detailTitle: 'Call Detail',
      columns: ['RPC 메서드', '복원 상태', 'gRPC 상태', '종료 코드'], cells: row => [row.name, row.state, row.grpc, row.exit],
      rowLabel: row => row.name === 'ExecSync' ? row.name + ' / 종료 코드 ' + row.exit : undefined,
      metrics: [['제어 소켓 연결', totals.controlConnections], ['CRI 호출', callSamples.length],
        ['완전 복원', callSamples.filter(row => row.state === 'complete').length], ['부분 복원', callSamples.filter(row => row.state === 'partial').length]],
      tableLabel: '복원된 CRI 호출',
      detail: selected && { title: selected.title || selected.name, sub: 'control-socket-lab / HTTP/2 stream ' + selected.stream,
        fields: [['Unix 경로', selected.path], ['gRPC 상태', selected.grpc], ['종료 코드', selected.exit],
          ['복원 상태', selected.state], ['근거 조각', selected.fragments], ['대상 Pod', selected.pod]], action: evidence }
    }),
    diff: () => {
      const compare = selected || diffSamples[0];
      return {
        title: 'Pod Diff', source: 'api-usage-lab / namespace: rrudrok-api', detailTitle: 'Difference Detail',
        columns: ['비교 Pod', 'retained', '상대', '합계'], cells: row => [row.name, row.baseline, row.compared, row.baseline + row.compared],
        metrics: [['기준 Pod', 'retained'], ['비교 Pod', compare.name], ['기준', compare.baseline], ['상대', compare.compared]],
        bars: [['retained', compare.baseline], [compare.name, compare.compared]],
        detail: selected && { title: 'retained / ' + compare.name, sub: 'rrudrok-api / network_diffs',
          fields: [['retained', compare.baseline], ['outbound_http_client', 3], ['tls_egress_chain', 8], [compare.name, compare.compared],
            ...(compare.tlsChainCount ? [['tls_egress_chain', compare.tlsChainCount, 'compared-tls-chain']] : [])], action: evidence }
      };
    }
  };
  return views[tab]();
}

function Records({ model, rows, loadedRows, selected, select, page, size, link, categories: options, kind, provenance }) {
  return <div className="network-evidence-grid">
    <section className="panel">
      <PanelHead title={model.title} sub={model.source}/>
      <div className="network-records">
        {options && <nav className="network-categories" aria-label="소켓 레코드 유형">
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
        {!rows.length && <Empty>선택한 조건에 해당하는 레코드가 없습니다.</Empty>}
      </div>
      {loadedRows.length > size && <div className="network-record-pager"><Pager page={page} total={loadedRows.length} size={size}
        onChange={p => { window.location.hash = link({ p, selected: undefined }); }}/></div>}
      <DataSource>{provenance}</DataSource>
    </section>
    <section className="panel">
      <PanelHead title={model.detailTitle}/>
      {model.detail ? <div className="network-detail">
        <h3>{model.detail.title}</h3>
        {model.detail.sub && <p className="mono">{model.detail.sub}</p>}
        <Facts items={model.detail.fields.map(([label, value, key]) => [label, shown(value), key])}/>
        {(model.detail.action || model.detail.secondaryAction) && <div className="network-detail-actions">
          {[model.detail.secondaryAction, model.detail.action].filter(Boolean).map(action =>
            <a key={action.title} className={'btn' + (action.primary ? ' primary' : '')} href={action.href}>{action.title}</a>)}
        </div>}
      </div> : <Empty>표시할 상세 정보가 없습니다.</Empty>}
    </section>
  </div>;
}

export default function NetworkEvidence({ params, sockets, legacy, link }) {
  const tab = tabs.find(([id]) => id === params.tab)?.[0] || 'evidence';
  const kind = categories.find(([id]) => id === params.kind)?.[0] || 'tcp';
  const setTab = (tab, extras) => link({ tab, kind: undefined, selected: undefined, p: undefined, ...extras });
  const commonMetrics = legacy ? [['TCP 소켓', sockets.length], ['ARP', otherEvidence.filter(row => row.tab === 'arp').length]] : captureMetrics;
  const heading = <Title end={<nav className="tabs network-tabs" aria-label="Evidence 분석 탭">
    {tabs.map(([id, label]) => <a key={id} className={tab === id ? 'active' : undefined} href={setTab(id)}
      aria-current={tab === id ? 'page' : undefined}>{label}</a>)}
  </nav>}>{tab === 'evidence' ? 'Evidence' : 'Network'}</Title>;
  if (tab === 'evidence') return <>{heading}<Metrics items={commonMetrics}/>
    <EvidenceHome setTab={setTab} legacy={legacy} sockets={sockets}/>
  </>;

  const hasFilter = Boolean(params.peer || params.pod || params.scope);
  const matchesFilter = row => (!params.pod || row.pod === params.pod) &&
    (!params.peer || row.peer === params.peer) && (!params.scope || row.scope === params.scope);
  const scoped = sockets.filter(matchesFilter);
  const socketTab = tab === 'sockets' || tab === 'queues';
  const base = legacy || hasFilter ? scoped : socketSamples;
  const socketRows = kind === 'external' ? scoped.filter(row => row.scope === 'external').sort((a, b) => (a.number ?? 0) - (b.number ?? 0))
    : tab === 'queues' || kind === 'tcp' ? base
    : kind === 'time-wait' ? (legacy ? [] : timeWaitSamples.filter(matchesFilter))
    : base.filter(row => row.conntrack);
  const labRows = { arp: arpSamples, sessions: sessionSamples, unix: callSamples, diff: diffSamples };
  const pid = contextFor(params.pid)?.process.pid;
  const legacyRows = otherEvidence.filter(row => row.tab === tab &&
    (!params.pid || (pid !== undefined && row.pid === pid)) && (!params.pod || row.pod === params.pod));
  const items = socketTab ? socketRows : legacy ? legacyRows : labRows[tab];
  const size = 8;
  const selectedIndex = items.findIndex(row => row.id === params.selected);
  const page = Math.max(1, Math.min(Number.parseInt(params.p, 10) || Math.floor(selectedIndex / size) + 1, Math.ceil(items.length / size)));
  const rows = items.slice((page - 1) * size, page * size);
  const selected = rows.find(row => row.id === params.selected) || rows[0];
  let model;
  if (socketTab) {
    model = socketView(tab, kind, items, selected, setTab, legacy, hasFilter, link);
  } else if (legacy) {
    const title = explorer.find(([id]) => id === tab)[1];
    model = {
      title, source: 'K-024', detailTitle: 'Record Detail', columns: ['관측 값', '유형', 'Pod'],
      cells: row => [row.name, row.type, row.pod], metrics: [['레코드', items.length]],
      detail: selected && { title: selected.name, sub: selected.id,
        fields: [['관측 유형', selected.type], ['근거 소스', selected.source], ['상세 내용', selected.detail]],
        action: { title: 'Evidence', href: link({ record: selected.id, selected: selected.id, p: page }) } }
    };
  } else {
    model = labView(tab, selected, setTab);
  }

  return <>{heading}<Metrics items={model.metrics}/>
    <Records model={model} rows={rows} loadedRows={items} selected={selected} select={id => link({ selected: id, p: page })}
      page={page} size={size} link={link} categories={tab === 'sockets' && categories} kind={kind}
      provenance={legacy ? 'K-024 / 예시 기록' : tab === 'unix' ? 'control-socket-lab / analysis-verified' : 'api-usage-lab / analysis-verified'}/>
  </>;
}
