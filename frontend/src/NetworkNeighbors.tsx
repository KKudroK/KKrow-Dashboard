import { ChevronDown, Code2, Network } from 'lucide-react';
import { Facts } from './ui';
import { metricHelp } from './NetworkEvidenceHelp';
import { field, rowKey, shown, tables, type Row } from './networkEvidenceV13';
import './NetworkNeighbors.css';

function NeighborState({ value }: { value: unknown }) {
  const state = shown(value);
  return <span className="neighbor-state" data-state={state}><i aria-hidden="true"/>{state}</span>;
}

export function NeighborSummary({ rows }: { rows: readonly Row[] }) {
  const counts = new Map([['REACHABLE', 0], ['STALE', 0], ['PERMANENT', 0]]);
  for (const row of rows) {
    const state = shown(row.state);
    counts.set(state, (counts.get(state) || 0) + 1);
  }
  const states = Array.from(counts);
  return <section className="panel neighbor-summary" aria-label="Neighbor state distribution">
    <div className="neighbor-total"><span>ARP / NDP neighbors{metricHelp('ARP / NDP neighbors')}</span><strong>{rows.length}</strong></div>
    <div className="neighbor-distribution">
      <div className="neighbor-track" aria-hidden="true">{states.map(([state, count]) => count > 0 &&
        <i key={state} data-state={state} style={{flexGrow:count}}/>)}</div>
      <ul>{states.map(([state, count]) => <li key={state}><NeighborState value={state}/><b>{count}</b>{metricHelp(state)}</li>)}</ul>
    </div>
  </section>;
}

export function NeighborRows({ rows, selected, link }: {
  rows: readonly Row[]; selected?: Row; link: (id: string) => string;
}) {
  const identities = rows.map(row => JSON.stringify([row.node_id, row.ip_addr, row.mac_addr, row.dev_name, row.state]));
  const counts = new Map<string, number>();
  for (const identity of identities) counts.set(identity, (counts.get(identity) ?? 0) + 1);
  return rows.map((row, index) => {
    const id = rowKey(row, tables.arp);
    const repeated = (counts.get(identities[index]) ?? 0) > 1;
    const address = shown(row.neigh_addr);
    return <tr key={id} className={row === selected ? 'network-selected' : undefined}>
      <td><a href={link(id)} aria-current={row === selected ? 'true' : undefined}
        aria-label={repeated ? [row.ip_addr, row.node_id, 'kernel address', address].join(' ') : undefined}>
        <span className="neighbor-address">{shown(row.ip_addr)}</span><small>{shown(row.node_id)}</small>
      </a></td>
      <td><span className="neighbor-address">{shown(row.mac_addr)}</span><small>{shown(row.dev_name)}</small></td>
      <td><NeighborState value={row.state}/>
        {repeated && <small className="neighbor-address" title={'Kernel address: ' + address}>{address}</small>}</td>
    </tr>;
  });
}

export function NeighborDetails({ row }: { row: Row }) {
  return <div className="network-detail neighbor-detail" tabIndex={0} aria-label="Selected neighbor">
    <header className="neighbor-identity">
      <Network size={20} aria-hidden="true"/>
      <div><h3>{shown(row.ip_addr)}</h3><span>{shown(row.node_id)}</span></div>
      <NeighborState value={row.state}/>
    </header>
    <Facts items={tables.arp.fields.map(([label, key]) => [label, field(row, key)])}/>
    <details className="neighbor-stored"><summary><Code2 size={15} aria-hidden="true"/>Stored fields<ChevronDown size={15} aria-hidden="true"/></summary>
      <pre aria-label="Stored neighbor JSON"><code>{JSON.stringify(row, null, 2)}</code></pre>
    </details>
  </div>;
}
