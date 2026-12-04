import assert from 'node:assert/strict';
import { test } from 'node:test';
import { codeEvidence } from '../src/investigation-preview/evidence.ts';

const pc = '0x1004';
const path = '/var/run/serviceaccount/token';
const expression = JSON.stringify(path);
const source = {
  code: 'open(' + expression + ');', line_map: [{ line: 1, pcs: [pc] }],
  literals: [{ pc, kind: 'string', address: '0x2000', text: path }],
};

function clues(fields) {
  return codeEvidence(source, {
    blocks: [{ start: '0x1000', end: '0x1008' }],
    calls: [{ pc, target_name: 'open', ...fields }],
  });
}

test('legacy candidates stay candidates and preserve the independent source literal', () => {
  for (const fields of [
    { arg_status: 'unknown_signature', args: [], arg_candidates: [expression] },
    { args: [expression] },
  ]) {
    const evidence = clues(fields);
    const candidate = evidence.find(item => item.source.call);
    assert.equal(candidate.title, 'Candidate call argument');
    assert.equal(candidate.source.argument.candidate, true);
    assert.equal(candidate.credential, undefined);
    assert.ok(evidence.some(item => item.title === 'Token file path literal'));
  }
});

test('a recovered argument in a partial call keeps its position and evidence', () => {
  const evidence = clues({ arg_status: 'partial', args: [expression, null],
    arguments: [{ position: 1, status: 'constant', expression }, { position: 2, status: 'unknown', expression: null }],
    arg_candidates: [expression] });
  assert.equal(evidence.length, 1);
  assert.equal(evidence[0].title, 'Token path argument to a file call');
  assert.equal(evidence[0].source.argument.position, 1);
  assert.equal(evidence[0].source.argument.candidate, false);
});

test('a recovered input slot keeps its original number when earlier slots are absent', () => {
  const evidence = clues({ arg_status: 'partial', args: [expression],
    arguments: [{ position: 2, status: 'constant', expression }] });
  assert.equal(evidence[0].source.argument.position, 2);
  assert.equal(evidence[0].title, 'Token path argument');
});
