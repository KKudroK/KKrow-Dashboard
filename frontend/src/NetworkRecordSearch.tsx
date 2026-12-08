import { Search } from 'lucide-react';
import { canonicalIp, splitEndpoint, tables, type Row, type Table } from './networkEvidenceV13';

type EndpointMatch = (address: unknown, port?: unknown) => boolean;

export function networkAddressMatch(value: string): EndpointMatch | undefined {
  const address = value.trim();
  const exactIp = canonicalIp(address);
  if (exactIp) return ip => canonicalIp(ip) === exactIp;

  if (/^:?\d{1,5}$/.test(address)) {
    const port = Number(address.replace(/^:/, ''));
    if (address.startsWith(':')) return port <= 65535 ? (_, endpointPort) => endpointPort === port : undefined;
    return (ip, endpointPort) => endpointPort === port || Boolean(canonicalIp(ip)?.includes(address));
  }

  const bracketedIp = /^\[([^\]]+)\]$/.exec(address);
  if (bracketedIp) {
    const ip = canonicalIp(bracketedIp[1]);
    if (ip) return candidate => canonicalIp(candidate) === ip;
  }
  const endpoint = splitEndpoint(address);
  if (endpoint) return (ip, port) => canonicalIp(ip) === endpoint.ip && port === endpoint.port;

  const octets = address.replace(/\.$/, '').split('.');
  if (address.includes('.') && octets.length <= (address.endsWith('.') ? 3 : 4) &&
      octets.every(part => /^\d{1,3}$/.test(part) && Number(part) <= 255)) {
    return ip => Boolean(canonicalIp(ip)?.includes(address));
  }
}

export function matchesNetworkRecord(row: Row, table: Table, matches: EndpointMatch) {
  if (table === tables.conntrack) {
    return ['orig_src', 'orig_dst', 'reply_src', 'reply_dst']
      .some(key => matches(row[`${key}_ip`], row[`${key}_port`]));
  }
  if (table === tables.arp) return matches(row.ip_addr);
  return matches(row.src_ip, row.src_port) || matches(row.dst_ip, row.dst_port);
}

export default function NetworkRecordSearch({ value, onChange, ipOnly }: {
  value: string; onChange: (value: string) => void; ipOnly?: boolean;
}) {
  const label = ipOnly ? 'IP address' : 'IP address or port';
  return <div className="network-record-search" role="search" aria-label="Network record search">
    <label className="network-search-field"><Search size={15} aria-hidden="true"/>
      <input type="search" aria-label={label} placeholder={label} autoComplete="off" spellCheck={false}
        maxLength={64} value={value} onChange={event => onChange(event.target.value)}/>
    </label>
  </div>;
}
