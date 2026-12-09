import { useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { flushSync } from 'react-dom';
import { ArrowLeft, ChevronLeft, ChevronRight, X } from 'lucide-react';
import { Empty, Facts, Metrics, Pager, PanelHead, Pending, Title, href, type Fact } from './ui';
import { useCollectionRead, useNetworkRead } from './useCollection';
import { LoadingRows, SkeletonLine, SkeletonText, useSkeletonRowCount } from './Skeleton';
import NetworkEvidenceOverview, { MiniBars, evidenceSections, type Bar } from './NetworkEvidenceOverview';
import NetworkRecordSearch, { matchesNetworkRecord, networkAddressMatch } from './NetworkRecordSearch';
import FilterMenu from './FilterMenu';
import { NeighborDetails, NeighborRows, NeighborSummary } from './NetworkNeighbors';
import { metricHelp, panelHelp, unixGroupHelp } from './NetworkEvidenceHelp';
import HelpTip from './live/HelpTip';
import type { RouteParams, UrlParams } from './routeTypes';
import { apiUrl, bytes, endpoint, externalConntrack, evidenceLink, evidenceSocketScope, evidenceTab, field, isNetworkRecordSearch, isTcp, isUnix, matchesPeer, networkFilters, separateSocketGroup, separateSocketGroups, queueBytes, rowKey, shown, socketOwnerFacts, socketOwnerLabels, socketScope, tables, type InternalSocketEvidence, type QueueField, type Row, type Table } from './networkEvidenceV13';

type Page = { total: number; items: Row[] };

const queueMetrics = [
  ['unread', 'Unread receive data', 'Unread'], ['unsent', 'Unsent', 'Unsent'], ['unacked', 'Unacknowledged', 'Unacked']
] as const satisfies readonly (readonly [QueueField, string, string])[];
const queueColumns = [
  ['Socket / FD', 'queueSocket'], ['Local port', 'src_port'], ...queueMetrics.map(([key, , label]) => [label, key] as const)
] as const;
const sessionColumns = [['Pod', 'sessionPod'], ['Evidence source', 'source_kind'], ['Protocol', 'protocol'], ['Size', 'byteSize']] as const;
const timewaitColumns = [['Local address', 'local'], ['Peer address', 'peer'], ['TIME_WAIT', 'sock_addr']] as const;
const externalColumns = [['Local address', 'local'], ['Peer address', 'peer'], ['Pod', 'ownerPod'], ['Process', 'ownerProcess'], ['Sockets', 'sock_addr']] as const;
const tcpColumns = tables.sockets.columns.filter(([, key]) => key !== 'protocol');

function QueueValue({ value }: { value?: number }) {
  return value == null ? <span className="network-queue-missing" title="Not recorded">
    <span aria-hidden="true">N/A</span><span className="visually-hidden">Not recorded</span>
  </span> : bytes(value);
}

function recordValue(row: Row, key: string) {
  return key === 'unread' || key === 'unsent' || key === 'unacked' ? <QueueValue value={queueBytes(row, key)}/> : evidenceCell(row, key);
}

function evidenceCell(row: Row, key: string) {
  if (key === 'sessionPod') return shown(row.pod_name || row.pod_uid);
  if (key === 'byteSize') return bytes(typeof row.byte_length === 'number' ? row.byte_length : undefined);
  if (key !== 'queueSocket') return field(row, key);
  const fds = [...new Set((Array.isArray(row.owners) ? row.owners : [])
    .map(owner => owner.fd).filter((fd): fd is number => typeof fd === 'number'))].join(', ');
  return field(row, 'sock_addr') + (fds ? ' / FD ' + fds : '');
}

function SocketOwners({ row, preview = false, loading = false }: { row?: Row; preview?: boolean; loading?: boolean }) {
  if (!row) return <span className="network-owner-preview"><SkeletonText>Process / PID / FD</SkeletonText></span>;
  const owners = socketOwnerLabels(row);
  if (!owners.length) return <span className="muted">{loading ? <SkeletonText>No owner recorded</SkeletonText> : 'No owner recorded'}</span>;
  if (preview) return <span className="network-owner-preview" title={owners.join('\n')}>
    <span>{loading ? <SkeletonText>{owners[0]}</SkeletonText> : owners[0]}</span>
    {owners.length > 1 && <small>{loading ? <SkeletonText>{owners.length - 1} more</SkeletonText> : (owners.length - 1) + ' more'}</small>}
  </span>;
  return <ul className="network-socket-owners">{owners.map((owner, index) =>
    <li key={index}>{loading ? <SkeletonText>{owner}</SkeletonText> : owner}</li>)}</ul>;
}

function SocketOwnerColumn({ row, field, loading }: { row?: Row; field: 'ownerPod' | 'ownerProcess'; loading: boolean }) {
  const labels = row && socketOwnerFacts(row).map(owner => owner[field === 'ownerPod' ? 0 : 1][1]);
  const value = labels?.[0] ?? (row ? 'N/A' : field === 'ownerPod' ? 'Pod name' : 'Process / PID');
  return <span className="network-owner-preview" title={loading ? undefined : labels?.join('\n')}>
    <span>{loading ? <SkeletonText>{value}</SkeletonText> : value}</span>
    {labels && labels.length > 1 && <small>{loading ? <SkeletonText>{labels.length - 1} more</SkeletonText> : (labels.length - 1) + ' more'}</small>}
  </span>;
}

function EvidenceRow({ row, columns, ownerPreview, loading, link, selected }: {
  row?: Row; columns: Table['columns']; ownerPreview: boolean; loading: boolean; link?: string; selected?: boolean;
}) {
  return <tr className={loading ? 'skeleton-table-row network-record-preview' : selected ? 'network-selected' : undefined}>
    {columns.map(([label, key], index) => {
      const value = row && (index === 0 ? evidenceCell(row, key) : recordValue(row, key));
      return <td key={key}>{key === 'ownerPod' || key === 'ownerProcess' ? <SocketOwnerColumn row={row} field={key} loading={loading}/>
        : key === 'owner' && ownerPreview ? <SocketOwners row={row} preview loading={loading}/>
        : loading ? (value !== undefined ? <SkeletonText>{value}</SkeletonText>
          : <SkeletonLine size={index === 0 ? 'wide' : key === 'state' || key === 'protocol' || key === 'byteSize' ? 'short' : 'medium'}/>)
          : index === 0 ? <a href={link} aria-label={label + ' ' + value} aria-current={selected ? 'true' : undefined}>{value}</a>
            : value}</td>;
    })}
  </tr>;
}

function selectEvidenceRow(event: MouseEvent<HTMLTableElement>) {
  if (event.defaultPrevented || event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const link = event.target instanceof Element
    ? event.target.closest<HTMLAnchorElement>('tbody > tr > td:first-child > a[href^="#/network?"]')
    : null;
  if (!link) return;

  event.preventDefault();
  if (link.hash === window.location.hash) return;

  // Commit the selected row before the browser can paint the released link without its pressed fill.
  const oldURL = window.location.href;
  window.history.pushState(null, '', link.hash);
  flushSync(() => {
    window.dispatchEvent(new HashChangeEvent('hashchange', { oldURL, newURL: window.location.href }));
  });
}

type Props = {
  params: UrlParams; sockets: readonly Row[]; capturedSockets: readonly Row[]; unmatched: Row[];
  addresses: ReadonlySet<string>; internal: InternalSocketEvidence; connectionRows: readonly Row[];
  caseId: string; nodes: {node_id: string; node_name: string}[]; scopeLabel?: string;
  emptySocketsLabel?: string; pending: boolean; socketsLoading: boolean;
  conntrackLoading: boolean; referencesLoading: boolean; hasRecordedSockets: boolean;
};
const size = 8;
const socketGroups = [['socket', 'TCP sockets'], ['timewait', 'TIME_WAIT'], ['conntrack', 'conntrack'], ['external', 'External candidate']];
const searchGroups = [['all-sockets', 'Sockets'], ['conntrack', 'Conntrack']];
const unixGroups = [['sockets', 'Unix sockets'], ['calls', 'Recovered calls'], ['runtime', 'Runtime CRI records']];
const sessionGroups = [['http', 'HTTP'], ['tls', 'TLS'], ['all', 'All sessions']];
const emptyRows: Row[] = [];
const clearEvidenceScope = { pid: null, process_id: null, pod: null, pod_uid: null, peerIp: null, peerPort: null, queue_socket: null };
const percentFormat = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 1 });

function isTlsSession(row: Row) {
  const tls = (row.detail_json as {tls?: unknown} | null)?.tls;
  return String(row.protocol || '').toLowerCase().includes('tls') ||
    [row.tls_sni, row.tls_cipher].some(value => typeof value === 'string' && value.trim() !== '') ||
    (tls != null && typeof tls === 'object' && Object.keys(tls).length > 0);
}

function matchesSessionGroup(row: Row, group: string) {
  if (group === 'all') return true;
  if (group === 'tls') return isTlsSession(row);
  return String(row.protocol).toLowerCase().includes(group);
}

function sessionProtocolTotals(rows: Row[]) {
  let http = 0, tls = 0, wire = 0;
  for (const row of rows) {
    const protocol = String(row.protocol || '').toLowerCase();
    if (protocol.includes('http')) http++;
    if (isTlsSession(row)) tls++;
    if (protocol === 'wire_payload') wire++;
  }
  return { http, tls, wire };
}

function SessionAddressSummary({ rows, loading = false }: { rows: readonly Row[]; loading?: boolean }) {
  const total = rows.length;
  const withAddress = rows.filter(row => [row.local_endpoint, row.remote_endpoint]
    .some(endpoint => typeof endpoint === 'string' && endpoint.trim() !== '')).length;
  const displayCount = (count: number) => {
    const countLabel = count.toLocaleString('en-US');
    return total ? countLabel + ' (' + percentFormat.format(count / total) + ')' : countLabel;
  };
  return <section className="network-session-address-summary" aria-label="Address availability for selected records">
    <p>Selected records <strong>{loading ? <SkeletonLine/> : total.toLocaleString('en-US')}</strong>
      <HelpTip lang="ko" text="선택한 목록의 기록을 주소 유무로 나눕니다. 로컬 주소나 상대 주소 중 하나라도 남아 있으면 With an address에 포함됩니다. 비율은 이 목록 전체를 기준으로 계산합니다."/></p>
    <MiniBars loading={loading} max={Math.max(1, total)} items={[
      ['With an address', withAddress, displayCount(withAddress)],
      ['Without an address', total - withAddress, displayCount(total - withAddress)],
    ]}/>
  </section>;
}

function SourceRecords({ row, tab }: { row: Row; tab: string }) {
  const attached = tab === 'queues' ? 'socket_skb' : 'control_socket';
  const { result: buffers, firstPage: bufferPreview } = useCollectionRead<Row>(apiUrl('buffers', { node: String(row.node_id), kind: attached }));
  const { result: calls, firstPage: callPreview } = useCollectionRead<Row>(tab === 'unix' ? apiUrl('sessions', { node: String(row.node_id), kind: 'control_socket_call' }) : undefined);
  const matchesSocket = (item: Row) => item.node_id === row.node_id && item.sock_addr != null && item.sock_addr === row.sock_addr;
  const matched = (records?: Row[]) => records?.filter(matchesSocket);
  const data = matched(buffers?.items);
  const decoded = matched(calls?.items);
  const loading = !buffers || (tab === 'unix' && !calls);
  const showCalls = tab === 'unix' && Boolean(calls?.error || decoded?.length || (!calls && callPreview?.some(matchesSocket)));
  const showBuffers = Boolean(buffers?.error || data?.length || (!buffers && bufferPreview?.some(matchesSocket)));
  if (!loading && !showCalls && !showBuffers) return null;
  return <div className="network-linked-data">
    {showCalls && <><h4>Calls recovered from this socket</h4>
      {calls?.error ? <p role="alert">{calls.error}</p> : !decoded ?
        <LoadingRows label="Loading linked calls" hasRecords={callPreview?.some(matchesSocket) ?? false}/> :
        decoded.map(call => <details key={String(call.session_id)}><summary>{shown(call.method || call.session_id)}</summary>
          <Facts items={tables.calls.fields.map(([label, key]) => [label, field(call, key)])}/>
          {typeof call.preview_text === 'string' && call.preview_text && <pre className="live-field">{call.preview_text}</pre>}
        </details>)}</>}
    {showBuffers && <><h4>{tab === 'queues' ? 'Recovered queue buffers' : 'Recovered Unix socket buffers'}</h4>
    {buffers?.error ? <p role="alert">{buffers.error}</p> : !data ?
      <LoadingRows label="Loading socket buffers" hasRecords={bufferPreview?.some(matchesSocket) ?? false}/> :
      data.map(buffer => <details key={String(buffer.buffer_id)}><summary>{shown(buffer.direction)} / {shown(buffer.byte_length)} B</summary>
        <Facts items={[['Recovery source', shown(buffer.buffer_kind)], ['Observation state', shown(buffer.temporal_state)],
          ['Socket address', shown(buffer.sock_addr)], ['Owning process', shown(buffer.comm)], ['PID', shown(buffer.host_pid)],
          ['FD', shown(buffer.fd)], ['TCP sequence', shown(buffer.tcp_seq)]]}/>
        {typeof buffer.preview_text === 'string' && buffer.preview_text && <pre className="live-field">{buffer.preview_text}</pre>}
      </details>)}</>}
    {loading && !showCalls && !showBuffers && <Pending label="Loading linked socket records"/>}
  </div>;
}

function recordIdentity(row: Row, table: Table) {
  const unixDetail = table === tables.unix || (table === tables.sockets && isUnix(row));
  const fields = unixDetail ? tables.unix.fields : table.fields;
  const record = shown(row[table.id]);
  const title = table === tables.queues ? 'Socket ' + evidenceCell(row, 'queueSocket')
    : table === tables.sessions ? evidenceCell(row, 'sessionPod')
    : table === tables.calls ? shown(row.method || row.host_header || row.protocol)
    : table === tables.references ? 'Socket reference ' + record
    : table === tables.conntrack ? 'Conntrack ' + record
    : unixDetail ? 'Unix socket ' + record
    : table === tables.sockets ? (row.is_timewait ? 'TIME_WAIT ' : 'Socket ') + record
    : record;
  const subtitle = table === tables.queues ? field(row, 'local') + ' → ' + field(row, 'peer')
    : table === tables.sessions ? record : shown(row.node_id || row.baseline_node_id || row.src_node_id);
  return { title, subtitle, fields, unixDetail };
}

function Details({ row, table, tab, scope, sockets, unixPeers, params, loading = false }: {
  row?: Row; table: Table; tab: string; scope: RouteParams; sockets: readonly Row[];
  unixPeers: ReadonlyMap<string, Row>; params: UrlParams; loading?: boolean;
}) {
  const identity = row && recordIdentity(row, table);
  const unixDetail = identity?.unixDetail ?? (table === tables.unix);
  const socketDetail = table === tables.sockets || table === tables.unix;
  const socket = !socketDetail && row?.sock_addr != null ? sockets.find(item => row.node_id === item.node_id && item.sock_addr === row.sock_addr) : undefined;
  const unixPeer = unixDetail && row?.peer_sk_addr ? unixPeers.get(JSON.stringify([row.node_id,row.peer_sk_addr])) : undefined;
  return <div className={tab === 'sessions' ? 'network-detail network-session-detail' : 'network-detail'}
    tabIndex={loading ? undefined : 0} aria-label={table.detail} aria-busy={loading}>
    {loading && <Pending label="Loading record details"/>}
    <h3>{identity?.title ?? <SkeletonLine size="medium"/>}</h3>
    <p className="mono">{identity?.subtitle ?? <SkeletonLine size="short"/>}</p>
    <Facts items={(identity?.fields ?? table.fields).flatMap(([label, key]): Fact[] => {
      if (socketDetail && key === 'owner') {
        const owners = row && socketOwnerFacts(row);
        return (owners?.length ? owners : [[['Pod', 'N/A'], ['Process', 'N/A'], ['FD', 'N/A']]]).flatMap((owner, index) =>
          owner.map(([ownerLabel, value]) => [ownerLabel, loading ? <SkeletonText>{value}</SkeletonText> : value, 'owner-' + index + '-' + ownerLabel] as Fact));
      }
      const value = row && recordValue(row, key);
      return [[label, loading ? (value !== undefined ? <SkeletonText>{value}</SkeletonText> : <SkeletonLine size="medium"/>) : value]];
    })}/>
    {(table === tables.sessions || table === tables.calls) && row?.preview_text != null &&
      <><h4>Recovered content</h4><pre className="live-field">{loading ? <SkeletonText>{String(row.preview_text)}</SkeletonText> : String(row.preview_text)}</pre></>}
    {row && !loading && (tab === 'queues' || unixDetail) && <SourceRecords row={row} tab={unixDetail ? 'unix' : tab}/>}
    {row && <div className="network-detail-actions" inert={loading}>
      {(table === tables.sessions || table === tables.calls) && row.process_key != null && row.pod_uid != null &&
        <a className="btn" href={href('workload',{node:String(row.node_id),pod:JSON.stringify([row.node_id,row.pod_uid]),process:String(row.process_key)})}>View owning process</a>}
      {unixPeer && <a className="btn" href={evidenceLink('unix',{node:String(unixPeer.node_id)},{row:rowKey(unixPeer,tables.unix)})}>View peer Unix socket</a>}
      {table === tables.sockets && isTcp(row) && !row.is_timewait && <a className="btn primary detail-action" href={evidenceLink('queues', scope, {
        queue_socket: rowKey(row, tables.queues), queue_kind: params.kind, queue_scope: params.scope, queue_group: params.socket_group
      })}>View TCP queues</a>}
      {socket && <a className="btn primary detail-action" href={evidenceLink('sockets', scope, {
        kind: params.queue_kind || 'all-sockets', scope: params.queue_scope, socket_group: params.queue_group,
        row: rowKey(socket, tables.sockets)
      })}>{tab === 'queues' ? 'View socket' : 'View linked socket'}</a>}
      {row.target_id != null && <a className="btn" href={href('cfg', {node: String(row.node_id), target_id: String(row.target_id)})}>View control flow</a>}
    </div>}
  </div>;
}

export default function V13NetworkEvidence({ params, sockets, capturedSockets, unmatched, addresses, internal,
  connectionRows, caseId, nodes, scopeLabel, emptySocketsLabel, pending, socketsLoading, conntrackLoading,
  referencesLoading, hasRecordedSockets }: Props) {
  const tab = evidenceTab(params);
  const scope = networkFilters(params);
  const group = params.group || (tab === 'sessions' ? 'http' : 'sockets');
  const kind = params.kind || 'socket';
  const searching = isNetworkRecordSearch(params);
  const [addressFilters, setAddressFilters] = useState<Partial<Record<string, string>>>({});
  const canFilterAddresses = !searching && ['sockets', 'queues', 'arp'].includes(tab);
  const addressFilter = canFilterAddresses ? (addressFilters[tab] ?? '') : '';
  const hasAddressFilter = Boolean(addressFilter.trim());
  const socketFilter = evidenceSocketScope(params);
  const peer = params.peerIp;
  const peerScope = { ...scope, peerIp: peer, peerPort: params.peerPort, scope: params.scope };
  const sockTable = tab === 'sockets';
  const queueSocket = tab === 'queues' && params.queue_socket?.startsWith('[') ? params.queue_socket : undefined;
  const stableRecordFrame = tab === 'queues' || tab === 'arp';
  const isCtx = sockTable && kind === 'conntrack';
  // Conntrack and ARP have node ownership only in the saved records.
  const nodeEvidenceInScope = !scope.pod && !scope.pid;
  const needsNodeScope = (isCtx || tab === 'arp') && !nodeEvidenceInScope;
  const externalCt = isCtx && params.scope === 'external_candidate';
  const isRef = sockTable && kind === 'socket_reference';
  const isCalls = tab === 'unix' && group !== 'sockets';
  const scrollRecords = sockTable || tab === 'queues' || tab === 'arp' || (tab === 'unix' && !isCalls);
  const tableWrap = useRef<HTMLDivElement>(null);
  const table: Table = tab === 'queues' ? tables.queues : tab === 'arp' ? tables.arp :
    tab === 'sessions' ? tables.sessions :
    tab === 'unix' ? isCalls ? tables.calls : tables.unix : isCtx ? tables.conntrack : isRef ? tables.references : tables.sockets;
  const collection = searching ? (isCtx ? 'conntrack' : 'sockets') : isCalls ? 'sessions' : undefined;
  const pageSize = searching ? 20 : size;
  const pageParam = Math.max(1, Math.floor(Number(params.page) || 1));
  const pageOffset = (pageParam - 1) * pageSize;
  const query: RouteParams = { node: scope.node, limit: pageSize, offset: pageOffset };
  if (searching) Object.assign(query, { ip: params.ip, port: params.port, exact_endpoint: true });
  if (isCalls) Object.assign(query, { pod: scope.pod, pid: scope.pid, kind: group === 'runtime' ? 'go_cri_object' : 'control_socket_call' });
  const callPreviewPage = useNetworkRead<Page>(isCalls ? apiUrl('sessions', { ...query, limit: 1 }) : undefined);
  const callPreview = callPreviewPage?.data;
  const callCountOnPage = callPreview?.items.length ? Math.min(pageSize, callPreview.total - pageOffset) : 0;
  const loadFullCallPage = callCountOnPage > (callPreview?.items.length ?? 0);
  const fullPage = useNetworkRead<Page>(collection && (!isCalls || loadFullCallPage) ? apiUrl(collection, query) : undefined);
  const paged = isCalls && !loadFullCallPage ? callPreviewPage : fullPage;
  const { result: sessions, firstPage: sessionPreview } = useCollectionRead<Row>(tab === 'sessions' ? apiUrl('sessions',{...scope,kind:params.source,value:params.search}) : undefined);
  const protocolTotals = useMemo(() => sessions?.items && sessionProtocolTotals(sessions.items), [sessions]);
  const { result: arp, firstPage: arpPreview } = useCollectionRead<Row>(tab === 'arp' && nodeEvidenceInScope ? apiUrl('neighbors', {node: scope.node}) : undefined);
  const needsFilteredConntrack = !searching && nodeEvidenceInScope && isCtx && Boolean(params.ip || params.port);
  const { result: filteredConntrack, firstPage: conntrackPreview } = useCollectionRead<Row>(needsFilteredConntrack ? apiUrl('conntrack', {node: scope.node, ip:params.ip, port:params.port}) : undefined);
  const ctRows = !nodeEvidenceInScope ? emptyRows : needsFilteredConntrack ? filteredConntrack?.items || emptyRows : connectionRows;
  const isOverview = tab === 'overview';
  const titleHelp = !isOverview && panelHelp[tab];
  const conntrackCount = useNetworkRead<Page>(isOverview && nodeEvidenceInScope ? apiUrl('conntrack', { node: scope.node, limit: 1 }) : undefined);
  const neighbors = useNetworkRead<Page>((isOverview || tab === 'arp') && nodeEvidenceInScope
    ? apiUrl('neighbors', { node: scope.node, limit: 1 }) : undefined);
  const scopedRows = useMemo(() => {
    if (collection || isOverview) return emptyRows;
    if (isRef) return unmatched;
    if (tab === 'sessions') return sessions?.items?.filter(row => matchesSessionGroup(row, group)) || emptyRows;
    if (tab === 'arp') return arp?.items || emptyRows;
    if (externalCt) return ctRows.filter(row => externalConntrack(row,addresses,internal));
    if (isCtx) return ctRows;
    return sockets.filter(s => {
      if (!matchesPeer(s, peer, params.peerPort)) return false;
      if (params.socket_group) {
        if (separateSocketGroup(s) !== params.socket_group) return false;
        if (sockTable) return true;
      }
      if (!params.socket_group && socketFilter && (separateSocketGroup(s) || socketScope(s, addresses, internal) !== socketFilter)) return false;
      if (tab === 'queues') return isTcp(s) && !s.is_timewait && (!queueSocket || rowKey(s, tables.queues) === queueSocket);
      if (tab === 'unix') return isUnix(s);
      if (kind === 'timewait') return s.is_timewait;
      if (kind === 'external') return socketFilter === 'external_candidate';
      return kind === 'all-sockets' || (isTcp(s) && !s.is_timewait);
    });
  }, [sockTable, isCtx, sockets, unmatched, sessions, group, arp, ctRows, externalCt, tab, kind, collection, isRef, isOverview, addresses, internal, peer, params.peerPort, socketFilter, params.socket_group, queueSocket]);
  const localRows = useMemo(() => {
    if (!hasAddressFilter) return scopedRows;
    const matches = networkAddressMatch(addressFilter);
    return matches ? scopedRows.filter(row => matchesNetworkRecord(row, table, matches)) : emptyRows;
  }, [addressFilter, hasAddressFilter, scopedRows, table]);
  const requested = params.row;
  const index = requested && !collection ? localRows.findIndex(row => rowKey(row, table) === requested) : -1;
  const page = collection ? pageParam : Math.min(index >= 0 ? Math.floor(index / size) + 1 : pageParam, Math.max(1, Math.ceil(localRows.length / size)));
  const pagedRows = paged?.data?.items || emptyRows;
  const rows = collection ? pagedRows : scrollRecords ? localRows : localRows.slice((page - 1) * size, page * size);
  const total = collection ? paged?.data?.total : localRows.length;
  const pages = total == null ? 1 : Math.max(1, Math.ceil(total / pageSize));
  const loading = collection ? !paged : (tab === 'sessions' && !sessions) || (nodeEvidenceInScope && tab === 'arp' && !arp) || (needsFilteredConntrack && !filteredConntrack);
  const error = paged?.error || sessions?.error || arp?.error || filteredConntrack?.error;
  const selected = (requested ? rows.find(r => rowKey(r, table) === requested) : undefined)
    ?? (!requested || hasAddressFilter ? rows[0] : undefined);
  const waiting = (loading || (!isCalls && tab !== 'sessions' && pending)) && !error && !needsNodeScope;
  const previewAddress = hasAddressFilter ? networkAddressMatch(addressFilter) : undefined;
  const previewBatch = !waiting ? emptyRows : (
    collection ? callPreview?.items ?? pagedRows : sessionPreview?.filter(row => matchesSessionGroup(row, group)) ?? arpPreview ??
    (tab === 'arp' ? neighbors?.data?.items : undefined) ??
    conntrackPreview?.filter(row => !externalCt || externalConntrack(row, addresses, internal)) ?? emptyRows
  ).filter(row => !hasAddressFilter || (previewAddress && matchesNetworkRecord(row, table, previewAddress)));
  const previewRows = !waiting ? emptyRows : (!socketFilter || params.socket_group) && rows.length ? rows
    : scrollRecords || collection ? previewBatch : previewBatch.slice((pageParam - 1) * size, pageParam * size);
  const knownNeighborTotal = tab === 'arp' && !hasAddressFilter ? neighbors?.data?.total ?? 0 : 0;
  const awaitingRows = tab !== 'unix' && tab !== 'sessions' && ((loading && !(tab === 'arp' && neighbors?.data?.total === 0)) ||
    (isCtx && !needsFilteredConntrack && conntrackLoading) || (isRef && referencesLoading) ||
    (!collection && !isCtx && !isRef && (sockTable || tab === 'queues') && socketsLoading && hasRecordedSockets));
  const knownRows = Math.max(previewRows.length, knownNeighborTotal, callCountOnPage);
  const showTableSkeleton = waiting && (knownRows > 0 || awaitingRows);
  const viewportRows = useSkeletonRowCount(tableWrap, showTableSkeleton, previewRows.length);
  const requestedRows = scrollRecords ? viewportRows : Math.min(viewportRows, pageSize);
  const skeletonRows = showTableSkeleton ? Math.min(requestedRows, knownNeighborTotal || (awaitingRows ? requestedRows : knownRows)) : 0;
  const detailPreview = requested ? previewRows.find(row => rowKey(row, table) === requested) : previewRows[0];
  const showDetailSkeleton = !!detailPreview || (skeletonRows > 0 && (!requested || awaitingRows));
  const detailRow = waiting ? detailPreview : selected;
  const scrollIndex = !scrollRecords ? -1 : requested ? (searching ? rows.findIndex(row => rowKey(row, table) === requested) : index)
    : !collection && page > 1 ? (page - 1) * size : -1;
  useLayoutEffect(() => { tableWrap.current?.scrollTo({ top: 0 }); }, [addressFilter, tab, group, kind, scope.node, scope.pod, scope.pid, peer]);
  useLayoutEffect(() => {
    const wrap = tableWrap.current;
    const table = wrap?.querySelector('table');
    const row = scrollIndex < 0 ? undefined : table?.tBodies[0]?.rows[scrollIndex];
    if (!wrap || !row) return;
    const viewport = wrap.getBoundingClientRect();
    const bounds = row.getBoundingClientRect();
    const zoom = wrap.currentCSSZoom || 1;
    if (bounds.top < viewport.top) wrap.scrollTop -= (viewport.top - bounds.top) / zoom;
    else if (bounds.bottom > viewport.bottom) wrap.scrollTop += (bounds.bottom - viewport.bottom) / zoom;
  }, [rows, scrollIndex, waiting]);
  const edit = (change: RouteParams) => href('network', { ...params, row: null, page: null, ...change });
  const stats = isOverview ? sockets.filter(s => isTcp(s) && !s.is_timewait) : emptyRows;
  const states: Record<string, number> = {};
  for (const s of stats) { const state = shown(s.state); states[state] = (states[state] || 0) + 1; }
  const timeWaitCount = isOverview ? sockets.filter(s => s.is_timewait).length : 0;
  const hasTcpPreview = stats.length > 0 || (hasRecordedSockets && !scope.node && nodeEvidenceInScope);
  const overviewConntrackLoading = isOverview && nodeEvidenceInScope && !conntrackCount;
  const neighborsLoading = isOverview && nodeEvidenceInScope && !neighbors;
  const navLink = (section: string) => {
    if (searching && section === 'sockets') return href('network', params);
    if (!peer || !['overview','sockets','queues'].includes(section)) return evidenceLink(section,scope);
    return evidenceLink(section,peerScope,section === 'sockets' ? {kind:'all-sockets'} : {});
  };
  const queueTotals = (key: QueueField) => {
    let total: number | undefined;
    for (const row of localRows) {
      const value = queueBytes(row, key);
      if (value != null) total = (total ?? 0) + value;
    }
    return total;
  };
  const emptyQueue = tab === 'queues' && !waiting && !error && !localRows.length;
  const queueSummary = tab === 'queues' ? queueMetrics.map(([key, label]) => [label, queueTotals(key)] as const) : [];
  const queueBars = queueSummary.flatMap(([label, total]): Bar[] => total === undefined ? [] : [[label, total, bytes(total)]]);
  const columns = tab === 'queues' ? queueColumns : tab === 'sessions' ? sessionColumns
    : sockTable && kind === 'timewait' ? timewaitColumns : sockTable && kind === 'external' ? externalColumns
    : sockTable && kind === 'socket' ? tcpColumns : table.columns;
  const ownerPreview = columns === tcpColumns || table === tables.unix;
  const displayRows = waiting ? Array.from({ length: skeletonRows }, (_, index) => previewRows[index]) : rows;
  const tableLayout = tab === 'queues' ? ' network-queue-table'
    : columns === tcpColumns || columns === externalColumns ? ' network-tcp-table' : table === tables.unix ? ' network-unix-table' : '';
  const title = searching ? (isCtx ? 'Conntrack results' : 'Socket results')
    : sockTable && !isRef && params.scope === 'unknown' ? 'Sockets without a peer IP'
    : externalCt ? 'External candidate conntrack entries' : sockTable && kind === 'external' ? 'External candidate sockets'
    : sockTable && isCtx ? 'Socket Records' : table.title;
  const options = searching ? searchGroups
    : sockTable && !isRef ? socketGroups : tab === 'unix' ? unixGroups : tab === 'sessions' ? sessionGroups : [];
  const unix = tab === 'unix' ? sockets.filter(isUnix) : emptyRows;
  const showUnixPeers = tab === 'unix' || (sockTable && !!selected && isUnix(selected));
  const unixPeers = useMemo(() => new Map(showUnixPeers ? capturedSockets.filter(isUnix).map(s => [rowKey(s,tables.unix),s]) : []), [capturedSockets, showUnixPeers]);
  const linkedUnix = unix.filter(s => s.peer_sk_addr);
  const pairedUnix = linkedUnix.filter(s => unixPeers.get(JSON.stringify([s.node_id,s.peer_sk_addr]))?.peer_sk_addr === s.sock_addr).length;
  function categoryHref(id: string) {
    const changes: RouteParams = { kind: id, scope: id === 'external' ? 'external_candidate' : externalCt || kind === 'external' ? null : params.scope, socket_group: null };
    if (id === 'conntrack') Object.assign(changes, {peerIp:null, peerPort:null});
    return edit(changes);
  }
  const socketGroupLabel = separateSocketGroups.find(([id]) => id === params.socket_group)?.[1];
  const filters = <>
    <FilterMenu language="en" name="Node" allLabel="All nodes" selected={scope.node} options={nodes.map(n => ({id:n.node_id, name:n.node_name || n.node_id}))}
      onChange={node => { location.hash = edit({...clearEvidenceScope, node}); }}/>
    {params.scope && <a className="btn detail-action" href={edit({scope:null, queue_socket:null,
      ...(kind === 'external' ? {kind:'all-sockets'} : {})})}>Clear scope filter</a>}
    {params.socket_group && <a className={socketGroupLabel ? 'btn network-active-socket-filter' : 'btn'}
      href={edit({socket_group:null, queue_socket:null})}
      aria-label={socketGroupLabel ? `Clear ${socketGroupLabel} filter` : undefined}>
      {socketGroupLabel ? <>{socketGroupLabel}<X size={13} aria-hidden="true"/></> : 'Clear socket type'}
    </a>}
    {scope.pod && <a className="btn" href={edit({pod:null, pod_uid:null, queue_socket:null})}>Clear pod filter</a>}
    {scope.pid && <a className="btn" href={edit({pid:null, process_id:null, queue_socket:null})}>Clear process filter</a>}
  </>;
  const searchNode = scope.node ? nodes.find(node => node.node_id === scope.node)?.node_name || scope.node : 'All nodes';
  const resultSummary = total == null ? searchNode : `${searchNode} / ${total} ${total === 1 ? 'record' : 'records'}`;
  const loadingMetric = <SkeletonLine/>;
  const unixLoadingMetric = !isCalls && unix.length ? loadingMetric : 'N/A';
  const sessionFallback = sessions ? 'N/A' : loadingMetric;
  return <div className="network-screen live-screen">
    <Title sub={scopeLabel} start={
      <a className="btn network-statistics-back" href={href('network', {...scope, scope:params.scope})}
        aria-label="Back to statistics" title="Back to statistics"><ArrowLeft size={18} aria-hidden="true"/></a>
    } end={<div className="network-evidence-actions">
      {canFilterAddresses && <NetworkRecordSearch value={addressFilter} ipOnly={tab === 'arp'}
        onChange={value => setAddressFilters(filters => ({ ...filters, [tab]: value }))}/>}
      <nav className="tabs network-tabs" aria-label="Network tabs">
      {([['overview', 'Overview'], ...evidenceSections.map(([id, label]) => [id, label])]).map(([id, label]) =>
        <a key={id} className={id === tab ? 'active' : undefined} aria-current={id === tab ? 'page' : undefined} href={navLink(id)}>{label}</a>)}
    </nav></div>}>{isOverview ? 'Evidence' : 'Network'}</Title>
    <div className="network-body">
      {isOverview ? <>
        {(socketsLoading || overviewConntrackLoading || neighborsLoading) && <Pending label="Loading network overview"/>}
        <Metrics items={[[ 'TCP sockets', socketsLoading ? <SkeletonLine/> : stats.length ],
          ['TIME_WAIT', socketsLoading ? <SkeletonLine/> : timeWaitCount],
          ['Conntrack', overviewConntrackLoading ? <SkeletonLine/> : conntrackCount?.data?.total ?? 'N/A'],
          ['ARP / NDP', neighborsLoading ? <SkeletonLine/> : neighbors?.data?.total ?? 'N/A']]}/>
        {conntrackCount?.error && <p className="v13-error" role="alert">{conntrackCount.error}</p>}
        {neighbors?.error && <p className="v13-error" role="alert">{neighbors.error}</p>}
        <NetworkEvidenceOverview source={caseId} stateSource="analysis.db" nodes={nodes.filter(n => !scope.node || n.node_id === scope.node).map(n => n.node_name || n.node_id).join(' / ')}
          tcpCount={stats.length} tcpStates={stats.length ? states : undefined} tcpLoading={socketsLoading} hasTcpPreview={hasTcpPreview}
          sectionLink={navLink} indicatorsLink={href('indicators')}/>
      </> : <>
        {stableRecordFrame && <div className={'network-evidence-summary' + (tab === 'queues' ? ' network-queue-summary' : '')}>
          {tab === 'arp' ? !needsNodeScope && !error && <NeighborSummary rows={arp?.items || emptyRows} loading={waiting}
            hasPreview={skeletonRows > 0}/> : <Metrics labelExtra={metricHelp}
              items={[[peer ? 'Peer sockets' : 'TCP sockets', waiting ? loadingMetric : localRows.length],
                ...queueSummary.map(([label, total]) => [label, waiting ? loadingMetric : <QueueValue value={total}/>] as const)]}/>}
        </div>}
        {tab === 'sessions' && <Metrics labelExtra={metricHelp} items={[[ 'Total records', sessions?.items?.length ?? sessionFallback ],
          ['HTTP family', protocolTotals?.http ?? sessionFallback], ['TLS', protocolTotals?.tls ?? sessionFallback],
          ['wire_payload', protocolTotals?.wire ?? sessionFallback]]}/>}
        {tab === 'unix' && <Metrics labelExtra={metricHelp} items={[[ 'Unix sockets', socketsLoading ? unixLoadingMetric : unix.length ],
          ['Reciprocal peers', pending ? unixLoadingMetric : pairedUnix], ['Peer reference only', pending ? unixLoadingMetric : linkedUnix.length - pairedUnix],
          ['No peer reference', pending ? unixLoadingMetric : unix.length - linkedUnix.length]]}/>}
        {peer && <section className="panel network-peer-summary"><div><small>Selected peer</small><h2 className="network-address">{endpoint(peer, params.peerPort)}</h2></div>
          <div className="network-actions">
            {tab !== 'queues' && <a className="btn" href={navLink('queues')}>TCP Queues</a>}
            <a className="btn" href={href('network',{...peerScope,view:'peer'})}>Linked sockets</a>
          </div></section>}
        <div className={tab === 'sessions' ? 'network-session-layout' + (requested ? ' showing-session-detail' : '') : 'network-record-layout'}>
        <div className={'network-evidence-grid' + (stableRecordFrame ? ' network-stable-record-frame' : '') +
          (stableRecordFrame && (requested || queueSocket) ? ' network-record-selected' : '') +
          (tab === 'arp' ? ' neighbor-grid' : tab === 'sessions' ? ' network-evidence-distribution' : '')}>
          <section className="panel" aria-busy={waiting}><PanelHead title={<>{title}{titleHelp && <HelpTip lang="ko" text={titleHelp}/>}</>}
            sub={searching ? <span className="network-record-count">{resultSummary}</span> : hasAddressFilter && !waiting && !error && !needsNodeScope
              ? <span className="network-record-count" role="status">{total} matching {total === 1 ? 'record' : 'records'}</span>
              : peer ? 'Peer address / ' + endpoint(peer, params.peerPort) : tab === 'arp' || isCtx ? 'Node-level kernel records' : caseId}
            end={<div className="live-actions">{filters}{sockTable && !searching && !isRef && !needsNodeScope && <a className="btn detail-action" href={href(isCtx?'conntrack':'sockets',{...scope,ip:peer || params.ip,port:params.peerPort || params.port})}>Raw records</a>}</div>}/>
            <div className="network-records">
              {!!options.length && <nav className={'network-categories' + (searching ? ' network-search-types' : '')}
                aria-label={searching ? 'Search record types' : sockTable ? 'Socket types' : 'Record types'}>{options.map(([id, name]) =>
                <a className="btn" key={id} aria-current={(externalCt ? 'external' : sockTable ? kind : group) === id ? 'page' : undefined}
                  href={sockTable ? categoryHref(id) : edit({group:id})}>{name}</a>)}</nav>}
              {(kind === 'external' || externalCt) && <nav className="network-external-types" aria-label="External candidate evidence types">
                <a className="btn" href={categoryHref('external')} aria-current={externalCt ? undefined : 'page'}>Sockets</a>
                <a className="btn" href={edit({kind:'conntrack',scope:'external_candidate',peerIp:null,peerPort:null})} aria-current={externalCt ? 'page' : undefined}>conntrack</a></nav>}
              {tab === 'sessions' && (waiting ? skeletonRows > 0 : !!sessions?.items) &&
                <SessionAddressSummary rows={waiting ? previewRows : localRows} loading={waiting}/>}
              {tab === 'queues' && queueBars.length > 0 && <MiniBars items={queueBars} loading={waiting}/>}
              {needsNodeScope ? <div className="network-scope-empty">
                <Empty>{isCtx ? 'Conntrack' : 'ARP / NDP'} records are available at node level.</Empty>
                <a className="btn" href={edit(clearEvidenceScope)}>View node records</a>
              </div> : error ? <p className="v13-error" role="alert">{error}</p> : !waiting && !rows.length ? <Empty>
                {hasAddressFilter ? 'No records match this address or port.' : emptyQueue ? 'No TCP queue records.' :
                  (sockTable && !isRef && !isCtx && emptySocketsLabel) || 'No records match these filters.'}
              </Empty> : waiting && (isCalls || tab === 'sessions') && !showTableSkeleton ? <Pending label="Loading records"/> :
                <div ref={tableWrap} className={scrollRecords ? 'table-wrap network-scroll-list' : 'table-wrap'}
                  role="region" aria-label="Recorded network evidence" tabIndex={waiting ? undefined : 0}>
                  {waiting && <Pending label="Loading records"/>}
                  <table className={'network-record-table' + tableLayout} onClick={selectEvidenceRow}>
                    <thead><tr>{columns.map(([label, key]) => <th key={key} scope="col" data-field={key}>{label}</th>)}</tr></thead>
                    <tbody aria-hidden={waiting || undefined}>{tab === 'arp'
                      ? <NeighborRows rows={displayRows} loading={waiting} selected={selected} link={id => edit({page:null, row:id})}/>
                      : displayRows.map((row, index) => {
                      const id = row && rowKey(row, table);
                      return <EvidenceRow key={id ?? index} row={row} columns={columns} ownerPreview={ownerPreview}
                        loading={waiting} selected={selected === row}
                        link={id && !waiting ? edit({page: collection || !scrollRecords ? page : null, row:id}) : undefined}/>;
                    })}</tbody>
                  </table>
                </div>}
            </div>
            {searching && pages > 1 && !error && !waiting && <nav className="network-search-pages" aria-label="Search result pages">
              <button className="btn" type="button" aria-label="Previous page" disabled={page <= 1}
                onClick={() => { location.hash = edit({page:page - 1}); }}><ChevronLeft size={16}/></button>
              <span>{page} / {pages}</span>
              <button className="btn" type="button" aria-label="Next page" disabled={page >= pages}
                onClick={() => { location.hash = edit({page:page + 1}); }}><ChevronRight size={16}/></button>
            </nav>}
            {!searching && !scrollRecords && total != null && !error && !waiting && <Pager dragSelector=".table-wrap, .panel-head"
              page={page} size={pageSize} total={total} onChange={n => { location.hash=edit({page:n}); }}/>}
          </section>
          <section className="panel" aria-busy={waiting}><PanelHead title={<>{kind === 'timewait' ? 'TIME_WAIT Detail' : kind === 'external' ? 'Candidate Detail' : table.detail}
            {tab === 'unix' && Object.hasOwn(unixGroupHelp, group) && <HelpTip lang="ko" text={unixGroupHelp[group]}/>}</>}
            end={stableRecordFrame && (requested || queueSocket) ?
              <a className="btn network-record-back" href={edit({ queue_socket: null })}>{tab === 'arp' ? 'Back to neighbors' : 'Back to queues'}</a> :
              requested && tab === 'sessions' && <a className="btn network-session-back" href={edit({page})}>Sessions</a>}/>
            {(waiting ? showDetailSkeleton : !!selected) ? tab === 'arp'
              ? <NeighborDetails key={detailRow && rowKey(detailRow, table)} row={detailRow} loading={waiting}/>
              : <Details row={detailRow} table={table} tab={tab} scope={peerScope} sockets={sockets}
                unixPeers={unixPeers} params={params} loading={waiting}/>
              : !waiting && <Empty>{needsNodeScope ? 'Select a record at node level.' : emptyQueue ? 'No socket selected.' : 'Select a record from the table.'}</Empty>}
          </section>
        </div>
        </div>
      </>}
    </div>
  </div>;
}
