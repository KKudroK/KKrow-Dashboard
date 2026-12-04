import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const server = await createServer({
  root: fileURLToPath(new URL('../', import.meta.url)),
  configFile: false,
  optimizeDeps: { noDiscovery: true },
  server: { middlewareMode: true, hmr: false, watch: null },
});
after(() => server.close());
const { externalConntrack, knownInternalFlows, socketScope } = await server.ssrLoadModule('/src/networkEvidenceV13.ts');

const client = { node_id: 'node-a', netns_inum: 11, protocol: 'tcp', state: 'ESTABLISHED',
  src_ip: '10.1.0.2', src_port: 40001, dst_ip: '192.0.2.8', dst_port: 443 };
const peer = { ...client, src_ip: client.dst_ip, src_port: client.dst_port, dst_ip: client.src_ip, dst_port: client.src_port };
const connection = { node_id: 'node-a', netns_inum: 1, protocol: 'tcp', status_bits: 2,
  orig_src_ip: client.src_ip, orig_src_port: client.src_port, orig_dst_ip: client.dst_ip, orig_dst_port: client.dst_port,
  reply_src_ip: peer.src_ip, reply_src_port: peer.src_port, reply_dst_ip: peer.dst_ip, reply_dst_port: peer.dst_port };
const noAddresses = new Set();
const pod = { node_id: client.node_id, pod_ip: client.src_ip, netns_inum: client.netns_inum };
function evidence(sockets, connections = [], pods = []) {
  return { services: new Set(), flows: knownInternalFlows(sockets, connections, pods, [['node-a', 1]]) };
}

test('reversed socket endpoints only establish an internal peer in their observed namespace', () => {
  const both = evidence([client, peer]);
  assert.equal(socketScope(client, noAddresses, both), 'cluster');
  assert.equal(socketScope({ ...client, netns_inum: 22 }, noAddresses, both), 'external_candidate');
  assert.equal(externalConntrack({ ...connection, netns_inum: 11 }, noAddresses, both), false);
  assert.equal(externalConntrack(connection, noAddresses, both), true);
  for (const ns of [22, null, 0]) {
    const mixed = evidence([client, { ...peer, netns_inum: ns }]);
    assert.equal(socketScope(client, noAddresses, mixed), 'external_candidate');
  }
  const missing = { ...client, netns_inum: null };
  assert.equal(socketScope(missing, noAddresses, evidence([missing, { ...peer, netns_inum: null }])), 'external_candidate');
});

test('a host conntrack flow to a listener can identify the client Pod when its namespace is unambiguous', () => {
  const listener = { ...peer, netns_inum: 1, state: 'LISTEN', dst_ip: null, dst_port: null };
  const exact = evidence([listener], [connection], [pod]);
  assert.equal(socketScope(client, noAddresses, exact), 'cluster');
  assert.equal(socketScope({ ...client, netns_inum: 22 }, noAddresses, exact), 'external_candidate');
  const reused = evidence([listener], [connection], [pod, { ...pod, netns_inum: 22 }]);
  assert.equal(socketScope(client, noAddresses, reused), 'external_candidate');
});

test('a direct host-to-Pod connection identifies the Pod reply only in the recorded Pod namespace', () => {
  const hostSocket = { ...client, netns_inum: 1 };
  const destinationPod = { ...pod, pod_ip: peer.src_ip, netns_inum: 22 };
  const internal = evidence([hostSocket], [connection], [destinationPod]);
  assert.equal(socketScope({ ...peer, netns_inum: 22 }, noAddresses, internal), 'cluster');
  assert.equal(socketScope(peer, noAddresses, internal), 'external_candidate');
});

test('conntrack links both local sockets through NAT without treating an inbound peer as local', () => {
  const front = { ...client, netns_inum: 1, dst_ip: '10.96.0.1' };
  const back = { ...peer, netns_inum: 1, src_ip: '192.168.76.10', src_port: 6443, dst_ip: '10.0.2.15', dst_port: 42009 };
  const nat = { ...connection, orig_dst_ip: front.dst_ip, reply_src_ip: back.src_ip, reply_src_port: back.src_port,
    reply_dst_ip: back.dst_ip, reply_dst_port: back.dst_port, status_bits: 446 };
  const local = evidence([front, back], [nat]);
  assert.equal(socketScope(back, noAddresses, local), 'cluster');
  assert.equal(socketScope(front, noAddresses, local), 'cluster');
  for (const incomplete of [
    evidence([back], [nat]),
    evidence([{ ...front, netns_inum: 22 }, back], [nat]),
    evidence([front, back], [{ ...nat, reply_dst_port: 42010 }]),
    evidence([front, back], [{ ...nat, status_bits: 0 }]),
  ]) assert.equal(socketScope(back, noAddresses, incomplete), 'external_candidate');
});

test('a wildcard listener proves a local destination only for a matching host address, family and port', () => {
  const accepted = { ...peer, netns_inum: 1 };
  const listener = { ...accepted, state: 'LISTEN', src_ip: '0.0.0.0', dst_ip: null, dst_port: null };
  const local = evidence([accepted, listener], [connection]);
  assert.equal(externalConntrack(connection, noAddresses, local), false);
  assert.equal(socketScope(accepted, noAddresses, local), 'external_candidate');
  for (const incomplete of [
    evidence([listener], [connection]),
    evidence([accepted, { ...listener, src_ip: '::' }], [connection]),
    evidence([accepted, { ...listener, src_port: listener.src_port + 1 }], [connection]),
    evidence([accepted, { ...listener, netns_inum: 22 }], [connection]),
  ]) assert.equal(externalConntrack(connection, noAddresses, incomplete), true);
});

test('address evidence still distinguishes known internal, external candidate, loopback and unknown peers', () => {
  const addresses = new Set([client.dst_ip]);
  const internal = evidence([]);
  for (const [ip, expected] of [[client.dst_ip, 'cluster'], ['10.9.0.1', 'external_candidate'],
    ['127.0.1.2', 'loop'], ['::1', 'loop'], ['::ffff:127.0.0.1', 'loop'],
    [null, 'unknown'], ['::', 'unknown'], ['0.0.0.0', 'unknown'], ['invalid', 'unknown']]) {
    assert.equal(socketScope({ ...client, netns_inum: null, dst_ip: ip }, addresses, internal), expected);
  }
});
