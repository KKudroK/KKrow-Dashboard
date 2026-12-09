import { Facts, Pending } from './ui';
import { SkeletonLine, SkeletonText } from './Skeleton';
import { metricHelp } from './NetworkEvidenceHelp';
import { field, rowKey, shown, tables, type Row } from './networkEvidenceV13';
import './NetworkNeighbors.css';

function NeighborState({ value, loading = false }: { value: unknown; loading?: boolean }) {
  const state = shown(value);
  return <span className="neighbor-state" data-state={loading ? undefined : state}>
    <i aria-hidden="true"/>{loading ? <SkeletonText>{value == null ? 'REACHABLE' : state}</SkeletonText> : state}
  </span>;
}

export function NeighborSummary({ rows, loading = false, hasPreview = false }: {
  rows: readonly Row[]; loading?: boolean; hasPreview?: boolean;
}) {
  const counts = new Map([['REACHABLE', 0], ['STALE', 0], ['PERMANENT', 0]]);
  for (const row of rows) {
    const state = shown(row.state);
    counts.set(state, (counts.get(state) || 0) + 1);
  }
  const states = Array.from(counts).sort(([, a], [, b]) => b - a);
  let offset = 0;
  return <section className="panel neighbor-summary" aria-label="Neighbor state distribution" aria-busy={loading}>
    <div className="neighbor-total"><span>ARP / NDP neighbors{metricHelp('ARP / NDP neighbors')}</span>
      <strong>{loading ? <SkeletonLine/> : rows.length}</strong></div>
    <div className="neighbor-distribution">
      <div className="neighbor-track" aria-hidden="true">
        {loading ? hasPreview && <SkeletonLine/> : rows.length > 0 &&
          <svg viewBox={`0 0 ${rows.length} 1`} preserveAspectRatio="none" shapeRendering="crispEdges">
            {states.filter(([, count]) => count > 0).map(([state, count]) => {
              const start = offset;
              offset += count;
              return <rect key={state} data-state={state} x={start} width={count} height="1"/>;
            })}
          </svg>}
      </div>
      <ul>{states.map(([state, count]) => <li key={state}><NeighborState value={state}/>
        <b>{loading ? <SkeletonLine/> : count}</b>{metricHelp(state)}</li>)}</ul>
    </div>
  </section>;
}

export function NeighborRows({ rows, selected, link, loading = false }: {
  rows: readonly (Row | undefined)[]; selected?: Row; link: (id: string) => string; loading?: boolean;
}) {
  const identities = rows.map(row => row && JSON.stringify([row.node_id, row.ip_addr, row.mac_addr, row.dev_name, row.state]));
  const counts = new Map<string, number>();
  for (const identity of identities) if (identity) counts.set(identity, (counts.get(identity) ?? 0) + 1);
  return rows.map((row, index) => {
    const id = row && rowKey(row, tables.arp);
    const identity = identities[index];
    const repeated = identity ? (counts.get(identity) ?? 0) > 1 : false;
    const address = shown(row?.neigh_addr);
    const display = (key: string, template: string) => loading ? <SkeletonText>{row ? shown(row[key]) : template}</SkeletonText> : shown(row?.[key]);
    const ip = <><span className="neighbor-address">{display('ip_addr', '000.000.000.000')}</span>
      <small>{display('node_id', 'capture node')}</small></>;
    return <tr key={id ?? index} className={loading ? 'neighbor-skeleton-row' : row === selected ? 'network-selected' : undefined}>
      <td>{id && !loading ? <a href={link(id)} aria-current={row === selected ? 'true' : undefined}
        aria-label={repeated ? [row?.ip_addr, row?.node_id, 'kernel address', address].join(' ') : undefined}>{ip}</a> : ip}</td>
      <td><span className="neighbor-address">{display('mac_addr', '00:00:00:00:00:00')}</span>
        <small>{display('dev_name', 'interface')}</small></td>
      <td><NeighborState value={row?.state} loading={loading}/>
        {repeated && <small className="neighbor-address" title={'Kernel address: ' + address}>{display('neigh_addr', address)}</small>}</td>
    </tr>;
  });
}

export function NeighborDetails({ row, loading = false }: { row?: Row; loading?: boolean }) {
  if (!row && !loading) return null;
  return <div className="network-detail neighbor-detail" tabIndex={loading ? undefined : 0} aria-label="Selected neighbor">
    <header className="neighbor-identity">
      <div><h3>{row ? shown(row.ip_addr) : <SkeletonLine size="medium"/>}</h3>
        <span>{row ? shown(row.node_id) : <SkeletonLine size="short"/>}</span></div>
      <NeighborState value={row?.state} loading={loading}/>
    </header>
    {loading && <Pending label="Loading neighbor details"/>}
    <Facts items={tables.arp.fields.map(([label, key]) => [label, loading
      ? (row ? <SkeletonText>{field(row, key)}</SkeletonText> : <SkeletonLine size="medium"/>) : row && field(row, key)])}/>
  </div>;
}
