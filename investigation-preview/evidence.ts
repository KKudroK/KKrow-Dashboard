import type { Process, RecoveredPseudocode } from '../src/live/contracts';
import { addressKey, recoveredCalls, type CallArgument, type CallFlow, type CallSite, type RecoveredLiteral } from './calls.ts';

export type AnalysisProcess = Process & { process_key?: string };
export type Pseudocode = RecoveredPseudocode & {
  literals?: RecoveredLiteral[];
};

export interface FileRecord {
  id: string;
  fd: number;
  path: string;
  database: string;
  inode_address: string | null;
  unlinked: boolean | number | null;
  json_pointer: string | null;
}

export interface FileEvidence {
  status: 'available' | 'partial' | 'unavailable';
  by_process: Record<string, FileRecord[]>;
}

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
    return ['핸들러 등록 경로 인자', displayValue];
  }
  if (absolutePath.test(value) && fileTarget.test(name) && argument.position === 1) {
    return tokenPath.test(value) ? ['토큰 파일 접근 호출의 경로 인자', displayValue, 'path'] : ['파일 접근 호출의 경로 인자', displayValue];
  }
  if (networkUrl.test(value)) return ['호출에 전달된 URL 인자', displayValue];
  if (apiPath.test(value)) return ['호출에 전달된 API 경로 인자', displayValue];
  if (tokenPath.test(value)) return ['호출에 전달된 토큰 경로 인자', displayValue, 'path'];
  if (methodText.test(value)) return ['HTTP 메서드 형태의 인자', displayValue];
  if (absolutePath.test(value) && argument.reference) return ['호출에 전달된 경로 인자', displayValue];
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
      if (line && quotedValue !== undefined) {
        const matched = confirmedArgumentsByLine.get(line) ?? new Set<string>();
        matched.add(quotedValue);
        confirmedArgumentsByLine.set(line, matched);
      }
      add(title, value, { kind: 'code', location: line ? location(line) : undefined, call, argument }, credential);
    }
  }

  inspected.forEach(({ strings, syntax }, index) => {
    const origin = { kind: 'code' as const, location: location(index + 1) };
    for (const { value, index: start } of strings) {
      if (confirmedArgumentsByLine.get(index + 1)?.has(value)) continue;
      if (tokenAssignment.test(syntax.slice(0, start)) && value.length >= 8 && value.length <= 256) {
        add('인증 관련 변수의 문자열 상수', value, origin, 'literal');
      } else if (tokenPath.test(value)) {
        add('토큰 파일 경로 상수', value, origin, 'path');
      } else if (networkUrl.test(value)) {
        add('코드에 있는 URL', value, origin);
      } else if (apiPath.test(value)) {
        add('코드에 있는 API 경로', value, origin);
      }
    }
  });

  return results;
}

export function processFiles(process: AnalysisProcess, files: FileEvidence | undefined): FileRecord[] {
  const prefix = process.node_name + ':';
  const matchingFiles = process.process_key ? files?.by_process[JSON.stringify([process.node_name, process.process_key])] : undefined;
  // The cluster index can prepend the node to the same process key stored in a node DB.
  const nodeFiles = process.process_key?.startsWith(prefix)
    ? files?.by_process[JSON.stringify([process.node_name, process.process_key.slice(prefix.length)])] : undefined;
  return matchingFiles ?? nodeFiles ?? [];
}

export function matchingOpenFiles(item: Evidence, records: FileRecord[]): FileRecord[] {
  const path = item.source.argument?.reference?.recoveredText ?? item.value;
  if (!path.startsWith('/') || (item.credential !== 'path' && item.title !== '파일 접근 호출의 경로 인자')) return [];
  return records.filter(record => record.path === path);
}

export function evidenceLocation(source: EvidenceSource): string {
  return [source.location && source.location.line + '행', ...(source.call ? [source.call.pc] : source.location?.pcs ?? [])].filter(Boolean).join(' / ');
}
