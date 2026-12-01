import assert from 'node:assert/strict';
import test from 'node:test';
import { codeEvidence } from './evidence.ts';

const url = 'https://example.test/status';

function flow(calls) {
  return { blocks: [{ start: '0x1000', end: '0x1100' }], edges: [], calls };
}

test('uses saved arguments and addresses even when the call target has no symbol', () => {
  const cfg = flow([{ pc: '0x1040', target: '0x2000', args: [JSON.stringify(url)] }]);
  const details = {
    code: 'result = sub_2000("' + url + '")\nif error { return }',
    line_map: [{ line: 1, pcs: ['0x1040'] }, { line: 2, pcs: ['0x001040'] }],
    literals: [{ pc: '0x1030', address: '0x3000', kind: 'text', text: url + 'trailing bytes' }],
  };
  const [clue] = codeEvidence(details, cfg).filter(item => item.source.call);
  assert.equal(clue.source.location.line, 1);
  assert.equal(clue.source.call.target, '0x2000');
  assert.equal(clue.source.argument.position, 1);
  assert.deepEqual(clue.source.argument.reference, { address: '0x3000', pc: '0x1030', basis: 'block_prefix' });
});

test('adds a useful string to the details of its address argument', () => {
  const cfg = flow([{ pc: '0x1040', args: ['&g_03000'] }]);
  const [clue] = codeEvidence({ code: '', literals: [{ address: '0x3000', kind: 'string', text: url }] }, cfg);
  assert.equal(clue.source.location, undefined);
  assert.equal(clue.value, '0x3000');
  assert.equal(clue.source.argument.reference.basis, 'argument_address');
  assert.equal(clue.source.argument.reference.recoveredText, url);
});

test('omits unlinked, incomplete, or conflicting strings instead of making separate cards', () => {
  const cfg = flow([{ pc: '0x1040', args: ['&g_03000'] }]);
  const literal = { address: '0x3000', kind: 'string', text: url };
  assert.deepEqual(codeEvidence({ code: '', literals: [literal] }), []);
  assert.deepEqual(codeEvidence({ code: '', literals: [{ ...literal, kind: 'text' }] }, cfg), []);
  assert.deepEqual(codeEvidence({ code: '', literals: [literal, { ...literal, text: 'https://another.test/status' }] }, cfg), []);
});

test('keeps a value and address match at the call PC distinct from a block candidate', () => {
  const cfg = flow([{ pc: '0x1040', args: [JSON.stringify(url)] }]);
  const [clue] = codeEvidence({
    code: '', literals: [
      { pc: '0x1040', address: '0x3000', kind: 'string', text: url },
      { pc: '0x1030', address: '0x3100', kind: 'string', text: url },
    ],
  }, cfg);
  assert.equal(clue.source.argument.reference.basis, 'same_pc');
  assert.equal(clue.source.argument.reference.address, '0x3000');
  assert.equal(clue.source.argument.reference.recoveredText, undefined);
});

test('does not pick between competing addresses or search across a previous call', () => {
  const cfg = flow([{ pc: '0x1020' }, { pc: '0x1040', args: [JSON.stringify(url)] }]);
  const ref = (pc, address) => ({ pc, address, kind: 'string', text: url });
  const find = literals => codeEvidence({ code: '', literals }, cfg).find(item => item.source.call);
  assert.equal(find([ref('0x1010', '0x3000')]).source.argument.reference, undefined);
  assert.equal(find([ref('0x1030', '0x3000'), ref('0x1035', '0x3100')]).source.argument.reference, undefined);
});

test('does not attach an unrelated string on the same line or invent a call without CFG records', () => {
  const code = 'os.ReadFile(path); label = "/help"; log("GET")\n/*\n"http://comment.test"\n*/';
  assert.deepEqual(codeEvidence({ code }), []);
  assert.deepEqual(codeEvidence({ code }, flow([{ pc: '0x1040', target_name: 'os.ReadFile', args: ['path'] }])), []);
});
