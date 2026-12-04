import type { RecoveredPseudocode } from '../live/contracts';
import { addressKey, recoveredCalls, type CallArgument, type CallFlow, type CallSite, type RecoveredLiteral } from './calls.ts';

export type Pseudocode = RecoveredPseudocode & {
  literals?: RecoveredLiteral[];
};

type CodeLocation = { line: number; pcs: string[] };
export type EvidenceSource = { kind: 'code'; location?: CodeLocation; call?: CallSite; argument?: CallArgument };

export interface Evidence {
  id: string;
  title: string;
  value: string;
  source: EvidenceSource;
  credential?: 'path' | 'literal';
}

const quoted = /"(?:\\.|[^"\\])*"/g;
const textAndComments = /"(?:\\.|[^"\\])*"|\/\/[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)/g;
const networkUrl = /^(?:https?|wss?|grpcs?|stratum(?:\+(?:tcp|ssl|tls))?):\/\/[^\s/"<>]+(?:[^\s"<>]*)$/i;
const apiPath = /^\/(?:api|apis)(?:\/[a-z0-9_%.{}:~-]+)+\/?$/i;
const tokenPath = /^\/(?:[^\s"]+\/)*(?:token|access[_-]?token|serviceaccount\.token)$/i;
const fileTarget = /^(?:os\.(?:ReadFile|Open|OpenFile)|io\/ioutil\.ReadFile|std::fs::(?:read|read_to_string)|open|open64|fopen|fopen64)$/;
const routeTarget = /^net\/http\.(?:(\(\*?ServeMux\))\.)?(?:Handle|HandleFunc)$/;
const methodText = /^(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|CONNECT|TRACE)$/;
const absolutePath = /^\/[a-z0-9_%{}:~./-]+$/i;
const tokenAssignment = /\b(?:access[_-]?token|auth[_-]?token|token|api[_-]?key)\s*(?::=|=)\s*$/i;

function inspectLine(text: string) {
  const strings: { value: string; index: number }[] = [];
  const syntax = text.replace(quoted, (part, index: number) => {
    strings.push({ value: part.slice(1, -1), index });
    return ' '.repeat(part.length);
  });
  return { strings, syntax };
}

function argumentClue(call: CallSite, argument: CallArgument): [string, string, Evidence['credential']?] | undefined {
  const value = argument.text ?? argument.reference?.recoveredText;
  const displayValue = argument.text ?? argument.reference?.address;
  if (!value || !displayValue) return;
  const name = call.targetName ?? '';
  const route = name.match(routeTarget);
  if (absolutePath.test(value) && route && argument.position === (route[1] ? 2 : 1)) {
    return ['Handler registration path argument', displayValue];
  }
  if (absolutePath.test(value) && fileTarget.test(name) && argument.position === 1) {
    return tokenPath.test(value) ? ['Token path argument to a file call', displayValue, 'path'] : ['Path argument to a file call', displayValue];
  }
  if (networkUrl.test(value)) return ['URL argument', displayValue];
  if (apiPath.test(value)) return ['API path argument', displayValue];
  if (tokenPath.test(value)) return ['Token path argument', displayValue, 'path'];
  if (methodText.test(value)) return ['HTTP method argument', displayValue];
  if (absolutePath.test(value) && argument.reference) return ['Path argument', displayValue];
}

export function codeEvidence(source?: Pseudocode, cfg?: CallFlow): Evidence[] {
  const results: Evidence[] = [];
  const seen = new Set<string>();
  const code = source?.code.replace(textAndComments, part => part.startsWith('"') ? part : part.replace(/[^\r\n]/g, ' '));
  const lines = code?.split(/\r?\n/) ?? [];
  const inspected = source?.mode === 'machine_listing' ? [] : lines.map(inspectLine);
  const pcsByLine = new Map<number, string[]>();
  const linesByPc = new Map<string, number[]>();
  for (const { line, pcs } of source?.line_map ?? []) {
    if (!Number.isInteger(line) || line < 1 || line > lines.length || !Array.isArray(pcs)) continue;
    pcsByLine.set(line, pcs);
    for (const raw of pcs) {
      const pc = addressKey(raw);
      if (!pc) continue;
      const locations = linesByPc.get(pc) ?? [];
      locations.push(line);
      linesByPc.set(pc, locations);
    }
  }
  const location = (line: number): CodeLocation => ({ line, pcs: pcsByLine.get(line) ?? [] });
  const add = (title: string, value: string, origin: EvidenceSource, credential?: Evidence['credential']) => {
    const callKey = origin.call ? [addressKey(origin.call.pc), origin.argument?.position] : null;
    const id = JSON.stringify([origin.kind, title, value, callKey]);
    if (seen.has(id)) return;
    seen.add(id);
    results.push({ id, title, value, source: origin, credential });
  };
  const confirmedArgumentsByLine = new Map<number, Set<string>>();
  const literals = source?.literals ?? [];

  for (const call of recoveredCalls(cfg, literals)) {
    const mapped = [...new Set(linesByPc.get(addressKey(call.pc) ?? '') ?? [])];
    for (const argument of call.arguments) {
      const clue = argumentClue(call, argument);
      if (!clue) continue;
      const [title, value, credential] = clue;
      const quotedValue = argument.text === undefined ? undefined : argument.expression.slice(1, -1);
      const matchingLines = mapped.filter(line => inspected[line - 1]?.strings.some(item => item.value === quotedValue));
      const line = mapped.length === 1 ? mapped[0] : matchingLines.length === 1 ? matchingLines[0] : undefined;
      if (!argument.candidate && line && quotedValue !== undefined) {
        const matched = confirmedArgumentsByLine.get(line) ?? new Set<string>();
        matched.add(quotedValue);
        confirmedArgumentsByLine.set(line, matched);
      }
      add(argument.candidate ? 'Candidate call argument' : title, value,
        { kind: 'code', location: line ? location(line) : undefined, call, argument },
        argument.candidate ? undefined : credential);
    }
  }

  inspected.forEach(({ strings, syntax }, index) => {
    const origin = { kind: 'code' as const, location: location(index + 1) };
    for (const { value, index: start } of strings) {
      if (confirmedArgumentsByLine.get(index + 1)?.has(value)) continue;
      if (tokenAssignment.test(syntax.slice(0, start)) && value.length >= 8 && value.length <= 256) {
        add('String literal in a credential-related variable', value, origin, 'literal');
      } else if (tokenPath.test(value)) {
        add('Token file path literal', value, origin, 'path');
      } else if (networkUrl.test(value)) {
        add('URL in code', value, origin);
      } else if (apiPath.test(value)) {
        add('API path in code', value, origin);
      }
    }
  });

  return results;
}

export function evidenceLocation(source: EvidenceSource): string {
  return [source.location && 'Line ' + source.location.line, ...(source.call ? [source.call.pc] : source.location?.pcs ?? [])].filter(Boolean).join(' / ');
}
