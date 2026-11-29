import React from 'react';
import { functions } from './data';
import type { DemoFunction } from './data';
import { BackLink } from './ui';
import './RecoveredCode.css';

const tokenPattern = /(\/\/.*|\b(?:func|if|goto|return|uintptr)\b|\bmain\.\w+|\bloc_[0-9a-fA-F]+\b|\b\d+\b)/g;

function CodeLine({ text }: { text: string }) {
  const indentation = text.match(/^ +/)?.[0] ?? '';
  const indentationStyle: React.CSSProperties & { '--source-indent-spaces': number } = {
    '--source-indent-spaces': indentation.length
  };
  const tokens = text.slice(indentation.length).split(tokenPattern).map((part, index) => {
    if (index % 2 === 0) return part;
    let type = 'keyword';
    if (part.startsWith('//')) type = 'comment';
    else if (part.startsWith('main.')) type = 'function';
    else if (part.startsWith('loc_')) type = 'label';
    else if (/^\d/.test(part)) type = 'number';
    return <span key={index} className={'syntax-' + type}>{part}</span>;
  });

  return <>
    {indentation && <span className="source-indent" style={indentationStyle}>{indentation}</span>}
    {tokens}
  </>;
}

function FunctionLabel({ name }: { name: string }) {
  return <><span className="function-symbol" aria-hidden="true">ƒ</span><span className="function-name">{name}</span></>;
}

function moveTab(event: React.KeyboardEvent<HTMLAnchorElement>) {
  const tab = event.currentTarget;
  const list = tab.parentElement;
  if (!list) return;
  const targets: Partial<Record<string, Element | null>> = {
    ArrowLeft: tab.previousElementSibling || list.lastElementChild,
    ArrowRight: tab.nextElementSibling || list.firstElementChild,
    Home: list.firstElementChild,
    End: list.lastElementChild
  };
  const target = targets[event.key];
  if (!(target instanceof HTMLElement)) return;
  event.preventDefault();
  target.focus();
  target.click();
}

export type RecoveredFunction = { id: string; name: string; address?: string | null };

type OpenedFunctions = Map<string, readonly RecoveredFunction[]>;
const FunctionTabsContext = React.createContext<[OpenedFunctions, React.Dispatch<React.SetStateAction<OpenedFunctions>>] | null>(null);

export function FunctionTabsProvider({ children }: { children: React.ReactNode }) {
  const history = React.useState<OpenedFunctions>(() => new Map());
  return <FunctionTabsContext value={history}>{children}</FunctionTabsContext>;
}

function useOpenedFunctions(targetId: string | null | undefined, selected?: RecoveredFunction) {
  const history = React.useContext(FunctionTabsContext);
  if (!history) throw new Error('Function tabs require FunctionTabsProvider.');
  const [opened, setOpened] = history;
  const { id, name, address } = selected ?? {};
  const tabs = (targetId && opened.get(targetId)) || [];
  React.useEffect(() => {
    if (!targetId || !id || !name) return;
    setOpened(previous => {
      const items = previous.get(targetId) ?? [];
      return items.some(item => item.id === id) ? previous : new Map(previous).set(targetId, [...items, { id, name, address }]);
    });
  }, [targetId, id, name, address, setOpened]);
  return selected && !tabs.some(item => item.id === selected.id) ? [...tabs, selected] : tabs;
}

export function RecoveredEditor({ processName, targetId, entries, selectedId, selected, codeLink, graphLink, source, controls, state, total }: {
  processName: string;
  targetId?: string | null;
  entries: readonly RecoveredFunction[];
  selectedId?: string;
  selected?: RecoveredFunction;
  codeLink: (id: string) => string;
  graphLink: string;
  source?: readonly string[];
  controls?: React.ReactNode;
  state?: React.ReactNode;
  total: number;
}) {
  const tabs = useOpenedFunctions(targetId, selected);
  const current = selected ?? tabs.find(tab => tab.id === selectedId);
  const parts = current?.name.split('.') || [];
  const shortName = parts.pop();
  const path = [processName, parts.join('.'), shortName].filter(Boolean);
  const body = React.useMemo(() => source && <ol>{source.map((line, index) =>
    <li key={index}><span className="source-number" aria-hidden="true">{index + 1}</span><code><CodeLine text={line}/></code></li>
  )}</ol>, [source]);
  return <div className={'recovered' + (controls ? ' recovered-live' : '')}>
    <header className="recovered-heading">
      <h1>Recovered Pseudocode</h1>
      <BackLink to={graphLink}>함수 제어 흐름도</BackLink>
    </header>
    <section className="recovered-editor" aria-label="복원 의사코드 편집기">
      <nav className="function-explorer" aria-label="함수 탐색기">
        <div className="explorer-summary"><span>탐색기</span><span>{total}</span></div>
        <div className="explorer-root">{path.slice(0, shortName ? -1 : undefined).join('　/　')}</div>
        {controls}
        <div className="explorer-items">{entries.map(item =>
          <a key={item.id} href={codeLink(item.id)} title={item.name} aria-current={item.id === selectedId ? 'page' : undefined}>
            <FunctionLabel name={item.name}/>
          </a>
        )}</div>
      </nav>
      <div className="recovered-document">
        {!!tabs.length && <div className="function-tabs" role="tablist" aria-label="열린 함수">
          {tabs.map((item, index) =>
            <a key={item.id} id={'tab-' + item.id} role="tab" aria-controls="recovered-source" title={item.name}
              aria-selected={item.id === selectedId} tabIndex={item.id === current?.id || (!current && index === 0) ? 0 : -1}
              href={codeLink(item.id)} onKeyDown={moveTab}>
              <FunctionLabel name={item.name}/>
            </a>
          )}
        </div>}
        <div className="source-path">{path.join('　/　')}</div>
        <div key={selectedId} id="recovered-source" role="tabpanel"
          aria-labelledby={current && 'tab-' + current.id}
          className="recovered-source" tabIndex={0}>
          {body ?? state}
        </div>
      </div>
      <footer className="source-status">{source && <><span>{current?.address || '—'}</span><span>/</span><span>{source.length}줄</span></>}</footer>
    </section>
  </div>;
}

const demoFunctions = functions.map(fn => ({ id: fn.name, name: fn.name, address: fn.address }));

export default function RecoveredCode({ processName, fn, codeLink, graphLink }: {
  processName: string;
  fn: DemoFunction;
  codeLink: (name: string) => string;
  graphLink: string;
}) {
  return <RecoveredEditor processName={processName} targetId={processName} entries={demoFunctions} selectedId={fn.name}
    selected={demoFunctions.find(item => item.id === fn.name)}
    codeLink={codeLink} graphLink={graphLink} source={fn.text} total={functions.length}/>;
}
