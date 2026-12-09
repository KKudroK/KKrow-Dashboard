import { useEffect, useMemo, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import { SkeletonLine } from '../Skeleton';
import type { FunctionDetail, FunctionListItem } from '../live/contracts';
import { readJson } from './api';
import type { CodeIndex, IndexedFunction } from './code-index';
import { evidenceLocation, type Evidence, type EvidenceSource, type Pseudocode } from './evidence';
import { failed, useRead, valueOf } from './useRead';

function lineOf(source: EvidenceSource | undefined) {
  return source?.location?.line;
}

type EvidenceCard = Evidence & { function: IndexedFunction };
type CardGroup = { first: EvidenceCard; occurrences: EvidenceCard[] };
type OccurrencePicker = { options: EvidenceCard[]; select: (item: EvidenceCard) => void };
const cardPageSize = 60;

const shortTitles: Record<string, string> = {
  'Handler registration path argument': 'Handler registration path',
  'Token path argument to a file call': 'Token file path',
  'Token path argument': 'Token file path',
  'Token file path literal': 'Token file path',
  'Path argument to a file call': 'File path',
  'URL argument': 'URL',
  'URL in code': 'URL',
  'API path argument': 'API path',
  'API path in code': 'API path',
  'HTTP method argument': 'HTTP method string',
  'Path argument': 'Path string',
};

function cardTitle(item: Evidence) {
  if (!item.source.argument?.candidate && item.source.call?.targetName === 'os/exec.Command' && item.source.argument?.position === 1
    && (item.source.argument.text || item.source.argument.reference?.recoveredText)) return 'Command argument';
  return shortTitles[item.title] ?? item.title;
}

function groupCards(cards: EvidenceCard[]) {
  const groups = new Map<string, CardGroup>();
  for (const item of cards) {
    const source = item.source;
    const call = source.call;
    const key = call?.target || call?.targetName
      ? JSON.stringify([item.function.id, item.title, item.value, call.target, call.targetName, source.argument?.position])
      : item.id;
    const group = groups.get(key);
    if (group) group.occurrences.push(item);
    else groups.set(key, { first: item, occurrences: [item] });
  }
  return [...groups.values()];
}

function codePriority(item: EvidenceCard) {
  if (item.credential === 'literal') return 5;
  if (item.credential === 'path') return 4;
  if (item.source.argument?.reference) return 3;
  if (item.source.call) return 2;
  return 1;
}

function loadPseudocode(fn: FunctionListItem, signal: AbortSignal) {
  const query = new URLSearchParams({ view: 'pseudocode', target_id: fn.target_id });
  return readJson<FunctionDetail>('/api/v1/functions/' + encodeURIComponent(fn.id) + '?' + query, signal);
}

export default function EvidencePanels({ index, preferredFunction, scopeStatus, emptyLabel }: {
  index: CodeIndex; preferredFunction: string; scopeStatus: string; emptyLabel?: string;
}) {
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState('');
  const [visibleCount, setVisibleCount] = useState(cardPageSize);
  const functionCards = useMemo(() => index.functions.flatMap(fn => fn.evidence
    .map(item => ({ ...item, id: fn.id + ':' + item.id, function: fn }))).sort((a, b) =>
      Number(b.function.id === preferredFunction) - Number(a.function.id === preferredFunction)
      || codePriority(b) - codePriority(a)), [index.functions, preferredFunction]);
  const all = useMemo(() => groupCards(functionCards), [functionCards]);
  const search = query.trim().toLowerCase();
  const matchesSearch = (item: EvidenceCard) => !search ||
    [cardTitle(item), item.title, item.value, evidenceLocation(item.source), item.function.name,
      item.source.call?.targetName, item.source.call?.target,
      item.source.argument?.reference?.address, item.source.argument?.reference?.recoveredText,
    ].some(text => text?.toLowerCase().includes(search));
  const filtered = all.filter(group => group.occurrences.some(matchesSearch));
  const selectedGroup = filtered.find(group => group.occurrences.some(item => item.id === selected && matchesSearch(item)));
  const activeGroup = selectedGroup ?? filtered[0];
  const active = selectedGroup?.occurrences.find(item => item.id === selected) ?? activeGroup?.occurrences.find(matchesSearch);
  const selectCard = (item: EvidenceCard) => setSelected(item.id);
  const occurrencePicker = activeGroup && activeGroup.occurrences.length > 1
    ? { options: activeGroup.occurrences, select: selectCard } : undefined;
  const functionCount = index.functions.length;

  return <>
    <section className="ci-panel ci-findings" aria-label="Evidence list">
      <div className="ci-findings-head">
        <div className="ci-findings-title">
          <h2>Clues</h2>
          <span aria-live="polite">{search ? `${filtered.length} of ${all.length}` : all.length}</span>
        </div>
        <p className="ci-findings-scope">{functionCount > 0 ? `Found in ${functionCount} recovered ${functionCount === 1 ? 'function' : 'functions'}` : 'From recovered code'}</p>
        {scopeStatus && <p className="ci-read-status" role="status">{scopeStatus}</p>}
        <label className="ci-search-field">
          <Search size={16} aria-hidden="true"/>
          <input type="search" aria-label="Search clues" placeholder="Search by value, function, or address" value={query}
            onChange={event => { setQuery(event.target.value); setVisibleCount(cardPageSize); }}/>
        </label>
      </div>
      <div className="ci-finding-scroll">
        {filtered.slice(0, visibleCount).map(group => {
          const currentGroup = group === activeGroup;
          const item = group.occurrences.find(matchesSearch) ?? group.first;
          const line = lineOf(item.source);
          const location = group.occurrences.length > 1 ? group.occurrences.length + ' locations'
            : line ? 'Line ' + line : evidenceLocation(item.source);
          const functionName = item.function.name;
          return <button type="button" key={group.first.id} onClick={() => selectCard(item)} aria-pressed={currentGroup}
            className={'ci-finding-card' + (currentGroup ? ' active' : '')}>
            <span className="ci-finding-top"><strong>{cardTitle(item)}</strong><span>{location}</span></span>
            <span className="ci-finding-value">{item.value}</span>
            {functionName && <span className="ci-finding-note">{functionName}</span>}
          </button>;
        })}
        {filtered.length > visibleCount && <button type="button" className="ci-findings-more"
          onClick={() => setVisibleCount(count => count + cardPageSize)}>Show more clues</button>}
        {!filtered.length && <p className="ci-muted-pad">{all.length ? 'No clues match your search.' : emptyLabel || 'No clues to display.'}</p>}
      </div>
    </section>
    {active ? <IndexedDetail key={active.function.id} fn={active.function} active={active} occurrences={occurrencePicker}/>
      : <EvidenceDetail extracted={[]} codeStatus={all.length && !filtered.length ? 'No clues match your search.' : ''}/>}
  </>;
}

function IndexedDetail({ fn, active, occurrences }: {
  fn: IndexedFunction; active: Evidence; occurrences?: OccurrencePicker;
}) {
  const load = useMemo(() => {
    if (fn.source) return;
    return async (signal: AbortSignal) => {
      const detail = await loadPseudocode(fn, signal);
      return detail.available && detail.view === 'pseudocode' ? detail.pseudocode : undefined;
    };
  }, [fn]);
  const result = useRead(load);
  const source = fn.source ?? valueOf(result);
  return <EvidenceDetail current={fn} active={active} source={source} extracted={fn.evidence} occurrences={occurrences}
    loading={!source && !result && !!fn.representations?.some(item => !item.startsWith('control_flow:'))}
    codeStatus={source ? '' : failed(result) ? 'Could not load the function source.' : !result ? 'Loading function source…' : 'No function source was saved.'}/>;
}

function EvidenceDetail({ current, source, active, extracted, codeStatus, occurrences, loading = false }: {
  current?: FunctionListItem; source?: Pseudocode; active?: Evidence; extracted: Evidence[]; codeStatus: string;
  occurrences?: OccurrencePicker; loading?: boolean;
}) {
  const [showAll, setShowAll] = useState(false);
  const codeArea = useRef<HTMLDivElement>(null);
  const activeLine = lineOf(active?.source);
  const callEvidence = active?.source.call ? active.source : undefined;
  const recordView = active && callEvidence && !activeLine;
  const body = source?.code.split(/\r?\n/) ?? [];
  const evidenceLines = new Set(extracted.map(item => lineOf(item.source)));
  const first = !showAll && activeLine ? Math.max(1, activeLine - 2) : 1;
  const last = showAll ? body.length : Math.min(body.length, activeLine ? activeLine + 2 : 22);
  useEffect(() => {
    const list = codeArea.current;
    if (!list) return;
    const row = activeLine ? list.querySelector<HTMLElement>('#evidence-line-' + activeLine) : null;
    list.scrollTop = row ? Math.max(0, row.offsetTop - 65) : 0;
  }, [activeLine, showAll, recordView, body.length]);

  return <section className="ci-panel ci-document" aria-label="Source evidence">
    <div className="ci-document-head">
      <div className="ci-document-info">
        {(recordView || current) && <span className="ci-document-label">{recordView ? 'Call evidence' : 'Function source'}</span>}
        <h2>{recordView ? cardTitle(active) : current?.name || 'Function source'}</h2>
        {source && !recordView && <p>
          {source.mode === 'machine_listing' ? 'Assembly Listing' : 'Recovered pseudocode'} ({body.length} {body.length === 1 ? 'line' : 'lines'})
          {activeLine && <span>Selected line {activeLine}</span>}
        </p>}
      </div>
      {!recordView && body.length > 0 && <div className="ci-view-switch" role="group" aria-label="Source display">
        <button aria-pressed={!showAll} type="button" onClick={() => setShowAll(false)}>Related lines</button>
        <button aria-pressed={showAll} type="button" onClick={() => setShowAll(true)}>All lines</button>
      </div>}
    </div>
    {callEvidence && <CallDetails source={callEvidence}/>}
    {occurrences && <div className="ci-occurrences" role="group" aria-label="Occurrences">
      <span>Occurrences</span>
      {occurrences.options.map(item => {
        const line = lineOf(item.source);
        const distinct = line && occurrences.options.filter(option => lineOf(option.source) === line).length === 1;
        return <button key={item.id} type="button" aria-pressed={item.id === active?.id} onClick={() => occurrences.select(item)}>
          {distinct ? 'Line ' + line : evidenceLocation(item.source)}
        </button>;
      })}
    </div>}
    {recordView ? null
      : <>
        <div className="ci-code-scroll" ref={codeArea} role="region" aria-label="Source lines" tabIndex={0}>
          {first > 1 && <div className="ci-gap">{first - 1} earlier {first === 2 ? 'line' : 'lines'} omitted</div>}
          {body.slice(first - 1, last).map((line, index) => {
            const number = first + index;
            const state = number === activeLine ? ' active' : evidenceLines.has(number) ? ' relevant' : '';
            return <div className={'ci-code-row' + state} key={number} id={'evidence-line-' + number}>
              <span className="ci-line-number">{number}</span><code>{highlight(line)}</code>
            </div>;
          })}
          {last < body.length && <div className="ci-gap">{body.length - last} later {body.length - last === 1 ? 'line' : 'lines'} omitted</div>}
          {!body.length && (loading ? <div role="status" aria-label="Loading function source">
            {Array.from({ length: 10 }, (_, index) => <div className="ci-code-row" key={index}>
              <span className="ci-line-number">{index + 1}</span><SkeletonLine size={index % 3 === 0 ? 'medium' : 'wide'}/>
            </div>)}
          </div> : <p className="ci-muted-pad">{codeStatus || 'No function source to display.'}</p>)}
        </div>
        {active && !callEvidence && <div className="ci-document-foot">{active.credential === 'path' ? 'The recovered code contains a token path. A token value requires separate evidence.'
          : active.credential === 'literal' ? 'The recovered code assigns this string to a credential-related variable. Actual use requires runtime evidence.'
            : 'This clue comes from recovered code. Confirm access or execution against runtime records.'}</div>}
      </>}
  </section>;
}

function CallDetails({ source }: { source: EvidenceSource }) {
  const { call, argument } = source;
  if (!call) return null;
  const ref = argument?.reference;
  const addressLabel = argument?.candidate || ref?.basis === 'block_value' || ref?.basis === 'block_prefix' ? 'Candidate string address' : 'String address';
  return <details className="ci-record ci-call-record">
    <summary>
      <span>Call target <strong>{call.targetName || call.target || 'Unknown target'}</strong></span>
      <span className="ci-call-more">Addresses and evidence</span>
    </summary>
    <dl>
      <dt>Call instruction address</dt><dd>{call.pc}</dd>
      {call.target && <><dt>Target address</dt><dd>{call.target}</dd></>}
      {argument && <><dt>{argument.candidate ? 'Candidate argument value' : 'Argument ' + argument.position}</dt><dd>{argument.expression}</dd></>}
      {argument?.candidate && call.argumentStatus && <><dt>Argument recovery status</dt><dd>{call.argumentStatus}</dd></>}
      {ref && <>
        <dt>{addressLabel}</dt><dd>{ref.address}</dd>
        {ref.recoveredText && <><dt>Value recovered from address</dt><dd>{ref.recoveredText}</dd></>}
        {ref.pc && <><dt>Referencing instruction address</dt><dd>{ref.pc}</dd></>}
      </>}
    </dl>
  </details>;
}

function highlight(line: string) {
  return line.split(/("(?:\\.|[^"\\])*"|\/\/.*|\b(?:if|goto|return|func|fn)\b)/g).map((part, index) =>
    index % 2 === 0 ? part : <span key={index} className={'ci-syntax-' + (part.startsWith('"') ? 'string' : part.startsWith('//') ? 'comment' : 'keyword')}>{part}</span>);
}
