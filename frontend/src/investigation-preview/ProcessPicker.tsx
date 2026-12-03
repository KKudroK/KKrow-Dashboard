import React, { useEffect, useRef, useState } from 'react';
import type { ClueAvailability } from './code-index';
import type { AnalysisProcess } from './evidence';

const groupLabels = {
  clues: '조사 단서 있음',
  unknown: '단서 유무 미확인',
  empty: '표시할 단서 없음',
};
type Group = keyof typeof groupLabels;
const groupOrder: Group[] = ['clues', 'unknown', 'empty'];

export function hasCode(process: AnalysisProcess) {
  return (process.code_units ?? 0) > 0 || (process.cfg_units ?? 0) > 0;
}

export function groupProcesses(processes: AnalysisProcess[], availability?: ClueAvailability): Record<Group, AnalysisProcess[]> {
  const groups: Record<Group, AnalysisProcess[]> = { clues: [], unknown: [], empty: [] };
  for (const process of processes) {
    const target = process.target_id;
    const hasClues = target ? availability?.[target] : undefined;
    const noCode = process.code_units === 0 && !hasCode(process);
    const group = hasClues === true ? 'clues' : hasClues === false || !target || noCode ? 'empty' : 'unknown';
    groups[group].push(process);
  }
  return groups;
}

function processLabel(row: AnalysisProcess) {
  return row.comm + ' / PID ' + row.pid + ' / ' + row.node_name;
}

export function ProcessPicker({ groups, selected, onSelect, onPreview }: {
  groups: Record<Group, AnalysisProcess[]>;
  selected: AnalysisProcess;
  onSelect: (id: string) => void;
  onPreview?: (process: AnalysisProcess) => void;
}) {
  const details = useRef<HTMLDetailsElement>(null);
  const trigger = useRef<HTMLElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const search = query.trim().toLowerCase();
  const visible = groupOrder.map(group => ({
    group,
    rows: groups[group].filter(row => processLabel(row).toLowerCase().includes(search)),
  })).filter(({ rows }) => rows.length);

  useEffect(() => {
    const dismiss = (event: PointerEvent) => {
      const menu = details.current;
      if (menu?.open && event.target instanceof Node && !menu.contains(event.target)) menu.open = false;
    };
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, []);

  const close = () => {
    if (details.current) details.current.open = false;
    trigger.current?.focus();
  };

  const label = processLabel(selected);
  return <details className="ci-process-picker" ref={details}
      onToggle={event => {
        if (event.currentTarget.open) searchInput.current?.focus();
        else setQuery('');
      }}
      onBlur={event => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
      }}
      onKeyDown={event => {
        if (event.key === 'Escape') {
          event.preventDefault();
          close();
        }
      }}>
      <summary ref={trigger} aria-label={'프로세스 변경, 현재 ' + label}>
        <span>프로세스 변경</span><span className="ci-process-arrow" aria-hidden="true">▾</span>
      </summary>
      <div className="ci-process-popover">
        <input ref={searchInput} type="search" aria-label="프로세스 검색" placeholder="이름, PID, 노드 검색"
          value={query} onChange={event => setQuery(event.target.value)}/>
        <div className="ci-process-list">
          {visible.map(({ group, rows }) => <section className={'ci-process-group ' + group} key={group} aria-label={groupLabels[group]}>
            <h3>{groupLabels[group]}<span>{rows.length}</span></h3>
            {rows.map(row => <button type="button" key={row.id} aria-pressed={row.id === selected.id}
              onPointerEnter={onPreview && row.id !== selected.id ? () => onPreview(row) : undefined}
              onFocus={onPreview && row.id !== selected.id ? () => onPreview(row) : undefined}
              onClick={() => { close(); if (row.id !== selected.id) onSelect(row.id); }}>
              {processLabel(row)}
            </button>)}
          </section>)}
          {!visible.length && <p>검색 결과가 없습니다.</p>}
        </div>
      </div>
    </details>;
}
