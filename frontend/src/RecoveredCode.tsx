import React from 'react';
import { X } from 'lucide-react';
import { functions } from './data';
import type { DemoFunction } from './data';
import { BackLink, Empty } from './ui';
import './RecoveredCode.css';

const tokenPattern = /(\/\/.*|\/\*.*?(?:\*\/|$)|"(?:\\.|[^"\\])*(?:"|$)|'(?:\\.|[^'\\])'|\b(?:0[xX][\da-fA-F_]+|0[bB][01_]+|\d[\d_]*)\b|[A-Za-z_]\w*(?:(?:\.|\/|::)[A-Za-z_]\w*)*)/g;
const keywords = new Set('func fn let mut const static unsafe if else goto return for while loop break continue switch case default match struct var void bool int char long unsigned uintptr true false nil null NULL'.split(' '));

export function CodeLine({ text }: { text: string }) {
  const parts = text.split(tokenPattern);
  return <>{parts.map((part, index) => {
    if (index % 2 === 0) return part;
    let type: string;
    if (part.startsWith('//') || part.startsWith('/*')) type = 'comment';
    else if (part.startsWith('"') || part.startsWith("'")) type = 'string';
    else if (/^\d/.test(part)) type = 'number';
    else if (keywords.has(part) || /^(?:[iu](?:8|16|32|64|128|size)|u?int(?:8|16|32|64)_t)$/.test(part)) type = 'keyword';
    else if (/^(?:loc|bb)_[\da-f]+$/i.test(part)) type = 'label';
    else if (/^\s*\(/.test(parts[index + 1])) type = 'function';
    else return part;
    return <span key={index} className={'syntax-' + type}>{part}</span>;
  })}</>;
}

function FunctionLabel({ name }: { name: string }) {
  return <><span className="function-symbol" aria-hidden="true">ƒ</span><span className="function-name">{name}</span></>;
}

function moveTab(event: React.KeyboardEvent<HTMLAnchorElement>) {
  const tab = event.currentTarget.parentElement;
  const list = tab?.parentElement;
  if (!tab || !list) return;
  const targets: Partial<Record<string, Element | null>> = {
    ArrowLeft: tab.previousElementSibling || list.lastElementChild,
    ArrowRight: tab.nextElementSibling || list.firstElementChild,
    Home: list.firstElementChild,
    End: list.lastElementChild
  };
  const target = targets[event.key]?.querySelector<HTMLAnchorElement>('[role="tab"]');
  if (!target) return;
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
  const close = (id: string) => {
    if (!targetId) return;
    setOpened(previous => {
      const items = previous.get(targetId);
      if (!items?.some(item => item.id === id)) return previous;
      const remaining = items.filter(item => item.id !== id);
      const next = new Map(previous);
      if (remaining.length) next.set(targetId, remaining);
      else next.delete(targetId);
      return next;
    });
  };
  return { tabs: selected && !tabs.some(item => item.id === selected.id) ? [...tabs, selected] : tabs, close };
}

export function RecoveredEditor({ processName, targetId, entries, selectedId, selected, codeLink, graphLink, source: rawSource, assembly = false, controls, state, total }: {
  processName: string;
  targetId?: string | null;
  entries: readonly RecoveredFunction[];
  selectedId?: string;
  selected?: RecoveredFunction;
  codeLink: (id?: string) => string;
  graphLink: string;
  source?: readonly string[];
  assembly?: boolean;
  controls?: React.ReactNode;
  state?: React.ReactNode;
  total: number;
}) {
  const source = React.useMemo(() => assembly ? rawSource : rawSource?.filter(line => !/^\s*\/\/\s*source\s*:/i.test(line)), [rawSource, assembly]);
  const { tabs, close } = useOpenedFunctions(targetId, selected);
  const current = selected ?? tabs.find(tab => tab.id === selectedId);
  const editor = React.useRef<HTMLDivElement>(null);
  const focusAfterClose = React.useRef(false);
  React.useLayoutEffect(() => {
    if (!focusAfterClose.current) return;
    focusAfterClose.current = false;
    editor.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"], .recovered-source')?.focus();
  }, [selectedId]);
  const closeTab = (index: number) => {
    if (focusAfterClose.current) return;
    const item = tabs[index];
    close(item.id);
    if (item.id === selectedId) {
      const next = tabs[index + 1] ?? tabs[index - 1];
      focusAfterClose.current = true;
      window.location.replace(codeLink(next?.id));
    } else {
      editor.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus();
    }
  };
  const parts = current?.name.split('.') || [];
  const shortName = parts.pop();
  const path = [processName, parts.join('.'), shortName].filter(Boolean);
  const body = React.useMemo(() => source && <ol>{source.map((line, index) =>
    <li key={index}><span className="source-number" aria-hidden="true">{index + 1}</span><code>{assembly ? line : <CodeLine text={line}/>}</code></li>
  )}</ol>, [source, assembly]);
  return <div className={'recovered' + (controls ? ' recovered-live' : '')}>
    <header className="recovered-heading">
      <h1>{assembly ? 'Assembly Listing' : 'Recovered Pseudocode'}</h1>
      <BackLink to={graphLink}>Control Flow Graph</BackLink>
    </header>
    <section className="recovered-editor" aria-label={assembly ? 'Assembly listing viewer' : 'Recovered pseudocode viewer'}>
      <nav className="function-explorer" aria-label="Function explorer">
        <div className="explorer-summary"><span>Explorer</span><span>{total}</span></div>
        <div className="explorer-root">{path.slice(0, shortName ? -1 : undefined).join('　/　')}</div>
        {controls}
        <div className="explorer-items dashboard-scrollbar">{entries.map(item =>
          <a key={item.id} href={codeLink(item.id)} title={item.name} aria-current={item.id === selectedId ? 'page' : undefined}>
            <FunctionLabel name={item.name}/>
          </a>
        )}</div>
      </nav>
      <div className="recovered-document" ref={editor}>
        {!!tabs.length && <div className="function-tabs dashboard-scrollbar" role="tablist" aria-label="Open functions">
          {tabs.map((item, index) => <div className="function-tab" role="presentation" key={item.id}>
            <a id={'tab-' + item.id} role="tab" aria-controls="recovered-source" title={item.name}
              aria-selected={item.id === selectedId} tabIndex={item.id === current?.id || (!current && index === 0) ? 0 : -1}
              href={codeLink(item.id)} onKeyDown={moveTab}>
              <FunctionLabel name={item.name}/>
            </a>
            <button className="function-tab-close" type="button" aria-label={'Close tab for ' + item.name}
              title={'Close tab for ' + item.name} onClick={() => closeTab(index)}>
              <X size={14} aria-hidden="true"/>
            </button>
          </div>)}
        </div>}
        <div className="source-path">{path.join('　/　')}</div>
        <div key={selectedId} id="recovered-source" role="tabpanel"
          aria-labelledby={current && 'tab-' + current.id}
          className="recovered-source dashboard-scrollbar" tabIndex={0}>
          {body ?? state ?? <Empty>Select a function in the explorer.</Empty>}
        </div>
      </div>
      <footer className="source-status">{source && <><span>{current?.address || 'N/A'}</span><span>/</span><span>{source.length} {source.length === 1 ? 'line' : 'lines'}</span></>}</footer>
    </section>
  </div>;
}

const demoFunctions = functions.map(fn => ({ id: fn.name, name: fn.name, address: fn.address }));

export default function RecoveredCode({ processName, fn, codeLink, graphLink }: {
  processName: string;
  fn?: DemoFunction;
  codeLink: (name?: string) => string;
  graphLink: string;
}) {
  return <RecoveredEditor processName={processName} targetId={processName} entries={demoFunctions} selectedId={fn?.name}
    selected={demoFunctions.find(item => item.id === fn?.name)}
    codeLink={codeLink} graphLink={graphLink} source={fn?.text} total={functions.length}/>;
}
