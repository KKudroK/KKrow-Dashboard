import type { FunctionListItem } from '../live/contracts';
import type { Evidence, Pseudocode } from './evidence';

export type IndexedFunction = FunctionListItem & { evidence: Evidence[]; source?: Pick<Pseudocode, 'code' | 'mode'> };
export type CodeIndex = { total: number; checked: number; functions: IndexedFunction[] };
export type ClueAvailability = Record<string, boolean>;
