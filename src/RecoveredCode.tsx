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
  return <><span className="function-symbol" aria-hidden="true">ƒ</span>{name.split('.').pop()}</>;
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

export default function RecoveredCode({ processName, fn, codeLink, graphLink }: {
  processName: string;
  fn: DemoFunction;
  codeLink: (name: string) => string;
  graphLink: string;
}) {
  const [moduleName, shortName] = fn.name.split('.');
  return <div className="recovered">
    <header className="recovered-heading">
      <h1>Recovered Pseudocode</h1>
      <BackLink to={graphLink}>함수 제어 흐름도</BackLink>
    </header>
    <section className="recovered-editor" aria-label="복원 의사코드 편집기">
      <nav className="function-explorer" aria-label="함수 탐색기">
        <div className="explorer-summary"><span>탐색기</span><span>{functions.length}</span></div>
        <div className="explorer-root">{processName}　/　{moduleName}</div>
        <div className="explorer-items">{functions.map(f =>
          <a key={f.name} href={codeLink(f.name)} aria-current={f === fn ? 'page' : undefined}>
            <FunctionLabel name={f.name}/>
          </a>
        )}</div>
      </nav>
      <div className="recovered-document">
        <div className="function-tabs" role="tablist" aria-label="열린 함수">
          {functions.map(f =>
            <a key={f.name} id={'tab-' + f.name} role="tab" aria-controls="recovered-source"
              aria-selected={f === fn} tabIndex={f === fn ? 0 : -1}
              href={codeLink(f.name)} onKeyDown={moveTab}>
              <FunctionLabel name={f.name}/>
            </a>
          )}
        </div>
        <div className="source-path">{processName}　/　{moduleName}　/　{shortName}</div>
        <div key={fn.name} id="recovered-source" role="tabpanel" aria-labelledby={'tab-' + fn.name}
          className="recovered-source" tabIndex={0}>
          <ol>{fn.text.map((line, index) =>
            <li key={index}><span className="source-number" aria-hidden="true">{index + 1}</span><code><CodeLine text={line}/></code></li>
          )}</ol>
        </div>
      </div>
      <footer className="source-status"><span>{fn.address}</span><span>/</span><span>{fn.text.length}줄</span></footer>
    </section>
  </div>;
}
