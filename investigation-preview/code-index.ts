import type { FunctionListItem } from '../src/live/contracts';
import type { Evidence, Pseudocode } from './evidence';

export type IndexedFunction = FunctionListItem & { evidence: Evidence[]; source?: Pick<Pseudocode, 'code' | 'mode'> };
export type CodeIndex = { total: number; checked: number; functions: IndexedFunction[] };
export type ClueAvailability = Record<string, boolean>;

export const clueAvailabilityPath = 'preview-clue-availability.json';

export function isInvestigationClue(item: Evidence) {
  return item.source.kind === 'code' && item.title !== '호출 인자의 문자열 주소';
}

function targetKey(target: string) {
  return Array.from(new TextEncoder().encode(target), byte => byte.toString(16).padStart(2, '0')).join('');
}

export function codeIndexPath(target: string) {
  return 'code-evidence/' + targetKey(target) + '.json';
}

export function functionMenuPath(target: string) {
  return 'function-menu/' + targetKey(target) + '.json';
}

export function codeSourcePath(functionId: string) {
  return 'code-source/' + encodeURIComponent(functionId) + '.json';
}
