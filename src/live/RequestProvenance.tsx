import { useState, type ReactNode } from 'react';
import { Braces, ChevronRight, Link2, Workflow } from 'lucide-react';
import { Empty, go, href } from '../ui';
import { useApi, usePage, useScreenPreparation, type LiveScreenProps } from './api';
import type { RequestProvenance as Request, RequestProvenancePage, RouteParams } from './contracts';
import ActivityProvenanceView from './ActivityProvenance';
import { original, ProvenanceFrame, ProvenancePager, ProvenanceScopeControls } from './ProvenanceControls';
import './RequestProvenance.css';

const requestPageSize = 16;
const states = { current: 'In progress at capture', not_current: 'Retained request', unknown: 'State unknown' };
const requestGroups = [
  ['current', 'In progress'],
  ['not_current', 'Retained'],
  ['unknown', 'Unknown state']
] as const;
const actions = {
  request: { name: 'HTTP request', icon: Braces },
  task: { name: 'Go task', icon: Workflow },
  connection: { name: 'Connection', icon: Link2 }
};
type Action = keyof typeof actions;

function requestLabel(row: Request) {
  return [row.method, row.path].flatMap(part => part ? [original(part)] : []).join(' ') || 'Unknown request';
}

function serverName(row: Request) {
  const name = row.pod_name || row.comm;
  return name ? original(name) : 'Unknown server';
}

function peerName(row: Request) {
  return row.peer_pod_uid && row.peer_pod_name ? original(row.peer_pod_name) : null;
}

function Status({ state }: { state: Request['request_state'] }) {
  return <span className={'provenance-status provenance-' + state}><i aria-hidden="true"/>{states[state]}</span>;
}

function ActionCard({ action, selected, select, label, sub }: {
  action: Action; selected: Action; select: (action: Action) => void; label: string; sub?: string;
}) {
  const { name, icon: Icon } = actions[action];
  return <button type="button" className={'provenance-step provenance-step-' + action}
    aria-pressed={selected === action} onClick={() => select(action)}>
    <span><Icon size={18} aria-hidden="true"/>{name}</span>
    <strong>{label}</strong>
    {sub && <small>{sub}</small>}
  </button>;
}

function ActionLink({ kind, children }: { kind: 'task' | 'connection'; children: ReactNode }) {
  return <div className={'provenance-edge provenance-edge-' + kind}><span>{children}</span></div>;
}

function RequestContent({ row }: { row: Request }) {
  const message = row.message;
  const headers = message?.headers ?? [];
  const host = message?.host;
  const displayHost = host && !headers.some(header => header.name.toLowerCase() === 'host');
  const requestTarget = row.path ?? '';
  const queryAt = requestTarget.indexOf('?');
  const path = queryAt === -1 ? requestTarget : requestTarget.slice(0, queryAt);
  const query = queryAt === -1 ? null : requestTarget.slice(queryAt + 1);
  const body = message?.body;
  const emptyBody = message?.body_status === 'empty';
  const wire = message?.wire;

  return <div className="provenance-request-content">
    <div className="provenance-content-title"><h3>Recovered request</h3></div>
    <div className="provenance-http-line">
      {row.method && <b>{original(row.method)}</b>}
      <span>{path ? original(path) : 'Unknown path'}</span>
      {row.protocol && <small>{original(row.protocol)}</small>}
    </div>
    <dl className="provenance-http-fields">
      {query !== null && <div><dt>Query</dt><dd>{query ? <code>{original(query)}</code> : 'Empty'}</dd></div>}
      {displayHost && <div><dt>Host</dt><dd><code>{original(host)}</code></dd></div>}
      {headers.map((header, index) => <div key={index}>
        <dt>{original(header.name)}</dt>
        <dd>{header.value ? <code>{original(header.value)}</code> : 'Empty'}</dd>
      </div>)}
      {!body && <div><dt>Body</dt><dd>{emptyBody ? 'Empty' : 'Unavailable'}</dd></div>}
    </dl>
    {body && <div className="provenance-body"><h4>Body</h4><pre>{original(body, true)}</pre></div>}
    {wire && <details className="provenance-recovered-message">
      <summary>HTTP bytes</summary><pre>{original(wire, true)}</pre>
    </details>}
  </div>;
}

function taskState(row: Request) {
  switch (row.goroutine_status?.toLowerCase().replace(/^_?g/, '')) {
    case 'waiting':
      return row.wait_reason?.trim().toLowerCase() === 'chan receive' ? 'Blocked on channel' : 'Waiting';
    case 'running': return 'Running';
    case 'runnable': return 'Runnable';
    case 'syscall': return 'In a system call';
    default: return 'State unknown';
  }
}

function TaskContent({ row }: { row: Request }) {
  return <div className="provenance-step-content">
    <div className="provenance-content-title"><h3>Go task</h3></div>
    <dl className="provenance-http-fields">
      <div><dt>Server</dt><dd>{serverName(row)}</dd></div>
      <div><dt>State</dt><dd>{taskState(row)}</dd></div>
    </dl>
  </div>;
}

function ConnectionContent({ row }: { row: Request }) {
  const peer = peerName(row);
  return <div className="provenance-step-content">
    <div className="provenance-content-title"><h3>Connection</h3></div>
    <dl className="provenance-http-fields">
      <div><dt>Server</dt><dd>{serverName(row)}{row.local_endpoint && <> · <code>{original(row.local_endpoint)}</code></>}</dd></div>
      <div><dt>Peer</dt><dd>{peer ?? 'Unknown pod'}{row.remote_endpoint && <> · <code>{original(row.remote_endpoint)}</code></>}</dd></div>
    </dl>
  </div>;
}

const operationLabels: Record<string, string> = {
  read: 'File read call', pread64: 'File read call', readv: 'File read call', preadv: 'File read call',
  write: 'File write call', pwrite64: 'File write call', writev: 'File write call', pwritev: 'File write call'
};

function ProcessActions({ row }: { row: Request }) {
  const records = row.process_observations;
  if (!records?.file_actions.length) return null;
  return <section className="provenance-process-actions" aria-label="Other process activity">
    <h3>Other process activity</h3>
    <ul>{records.file_actions.map((record, index) => <li key={index}>
      <strong>{operationLabels[record.operation] ?? original(record.operation) + ' call'}</strong>
      {record.path && <span>{original(record.path)}</span>}
    </li>)}</ul>
  </section>;
}

function RequestGraph({ row }: { row: Request }) {
  const [selected, select] = useState<Action>('request');
  const current = row.request_state === 'current';
  const task = current && row.goid != null;
  const connection = current && row.socket_status === 'linked' && row.fd != null && !!row.socket_address;
  const peer = peerName(row);
  const owner = serverName(row);

  return <section className="panel provenance-main" aria-labelledby="provenance-request-title">
    <header className="provenance-request-head">
      <div className="provenance-request-heading"><Status state={row.request_state}/>
        <h2 id="provenance-request-title">{requestLabel(row)}</h2>
        <p>{[row.pod_name || row.comm, row.runtime_version].flatMap(text => text ? [original(text)] : []).join(' · ')}</p>
      </div>
    </header>
    {(task || connection) && <div className="provenance-canvas">
      <h3>Observed activity</h3>
      <div className={'provenance-graph' + (task ? ' has-task' : '') + (connection ? ' has-connection' : '')}
        role="group" aria-label="Request graph">
        {task && <>
          <ActionCard action="task" label={taskState(row)}
            sub={owner} selected={selected} select={select}/>
          <ActionLink kind="task">Handles</ActionLink>
        </>}
        <ActionCard action="request" label={requestLabel(row)} sub={row.protocol ? original(row.protocol) : undefined}
          selected={selected} select={select}/>
        {connection && <>
          <ActionLink kind="connection">Socket</ActionLink>
          <ActionCard action="connection" label={peer ?? (row.remote_endpoint ? original(row.remote_endpoint) : 'Unknown peer')}
            sub={peer ? 'Peer pod' : undefined} selected={selected} select={select}/>
        </>}
      </div>
    </div>}
    <section className="provenance-content" aria-label="Selected activity" aria-live="polite">
      {selected === 'task' ? <TaskContent row={row}/>
        : selected === 'connection' ? <ConnectionContent row={row}/> : <RequestContent row={row}/>}
    </section>
    {connection && selected !== 'connection' && <div className="provenance-transport">
      <strong>Connection</strong>
      <span>{owner}{peer && <> · Peer pod <b>{peer}</b></>}</span>
      {row.remote_endpoint && <small>{original(row.remote_endpoint)}</small>}
    </div>}
    <ProcessActions row={row}/>
  </section>;
}

function RequestProvenanceView({ params, activeCase, onPrepared }: LiveScreenProps) {
  const page = usePage({ page: params.provenance_page });
  const scope = { node: params.node, process_id: params.process_id, pod_uid: params.pod_uid };
  const query = useApi<RequestProvenancePage>('/provenance/requests',
    { ...scope, limit: requestPageSize, offset: (page - 1) * requestPageSize });
  if (useScreenPreparation(onPrepared, query)) return null;
  const route = (changes: RouteParams = {}) => ({ ...params, evidence: 'provenance', ...changes });
  const data = query.data;
  return <ProvenanceFrame scope={scope} mode="requests" caseId={activeCase.case_id}>
    {query.error && <div className="live-state" role="alert">
      <p>Request graph unavailable</p><button type="button" className="btn" onClick={query.retry}>Retry</button>
    </div>}
    {data && (() => {
      if (data.case_id !== activeCase.case_id || (data.run_id && data.run_id !== activeCase.run_id))
        return <div className="panel"><Empty>Case unavailable</Empty></div>;
      const active = params.request_id ? data.items.find(row => row.id === params.request_id) : data.items[0];
      return <>
        <ProvenanceScopeControls scope={scope} nodes={activeCase.nodes}
          allProcesses={href('workload', { evidence: 'provenance', node: scope.node })}
          onNode={node => go('workload', route({ node, process_id: null, pod_uid: null, request_id: null, provenance_page: null }))}/>
        {data.status === 'unavailable' ? <div className="panel"><Empty>Request graph unavailable</Empty></div>
          : <div className="provenance-grid">
            <section className="panel provenance-list" aria-labelledby="provenance-list-title">
              <div className="provenance-list-head">
                <Braces size={18} aria-hidden="true"/><h2 id="provenance-list-title">Requests</h2><span>{data.total}</span>
              </div>
              {data.items.length ? <div className="provenance-request-groups">{requestGroups.map(([state, name]) => {
                const rows = data.items.filter(row => row.request_state === state);
                if (!rows.length) return null;
                return <section key={state}>
                  <h3 className={'provenance-group-name provenance-status provenance-' + state}><i aria-hidden="true"/>{name}</h3>
                  <ul>{rows.map(row => <li key={row.id}>
                    <a className="provenance-request-row" aria-current={row.id === active?.id || undefined}
                      href={href('workload', route({ request_id: row.id }))}>
                      <strong>{requestLabel(row)}</strong><ChevronRight size={15} aria-hidden="true"/>
                      <small>{serverName(row)}</small>
                    </a>
                  </li>)}</ul>
                </section>;
              })}</div> : <Empty>{data.total ? 'Empty page' : 'No Go HTTP requests'}</Empty>}
              {(data.total > data.limit || page > 1) && <ProvenancePager label="Request pages" page={page} size={data.limit} count={data.total}
                onChange={provenance_page => go('workload', route({ provenance_page, request_id: null }))}/>}
            </section>
            {active ? <RequestGraph key={active.id} row={active}/> : params.request_id &&
              <div className="panel provenance-main"><Empty>Request not found</Empty></div>}
          </div>}
      </>;
    })()}
  </ProvenanceFrame>;
}

export default function RequestProvenanceScreen(props: LiveScreenProps) {
  return props.params.activity !== undefined ? <ActivityProvenanceView {...props}/> : <RequestProvenanceView {...props}/>;
}
