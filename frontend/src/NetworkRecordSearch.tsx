import { useRef } from 'react';
import { Search } from 'lucide-react';
import { canonicalIp, endpoint, evidenceLink } from './networkEvidenceV13';
import type { UrlParams } from './routeTypes';

function searchEndpoint(value: string) {
  const address = value.trim();
  const ip = canonicalIp(address);
  if (ip) return { ip };

  if (/^\d{1,5}$/.test(address) && Number(address) <= 65535) return { port: Number(address) };

  const pair = /^(?:\[([^\]]+)\](?::(\d{1,5}))?|([^:]+):(\d{1,5}))$/.exec(address);
  if (!pair) return;
  const host = canonicalIp(pair[1] || pair[3]);
  const portText = pair[2] || pair[4];
  const port = portText == null ? undefined : Number(portText);
  if (host && (port == null || port <= 65535)) return { ip: host, port };
}

export default function NetworkRecordSearch({ node, params }: { node?: string; params?: UrlParams }) {
  const input = useRef<HTMLInputElement>(null);
  const kind = params?.kind === 'conntrack' ? 'conntrack' : 'all-sockets';
  const value = params?.ip ? endpoint(params.ip, params.port) : (params?.port || '');

  return <form className="network-record-search" role="search" aria-label="Network record search" onSubmit={event => {
    event.preventDefault();
    const field = input.current;
    if (!field) return;
    const selected = searchEndpoint(field.value);
    if (!selected) {
      field.setCustomValidity('Enter an IP address, a port, or an IP address with a port. Use brackets around an IPv6 address with a port.');
      field.reportValidity();
      return;
    }
    location.hash = evidenceLink('sockets', { node }, { ...selected, kind, network_search: 1 });
  }}>
    <input key={value} ref={input} type="search" aria-label="IP address or port" placeholder="IP address or port"
      autoComplete="off" spellCheck={false} defaultValue={value} required onInput={event => event.currentTarget.setCustomValidity('')}/>
    <button className="btn" type="submit"><Search size={15} aria-hidden="true"/>Search</button>
    {params && <a className="btn" href={evidenceLink('sockets', { node }, kind === 'conntrack' ? { kind } : {})}>Clear search</a>}
  </form>;
}
