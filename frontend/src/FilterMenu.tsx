import { useEffect, useRef } from 'react';
import { Check, ChevronDown } from 'lucide-react';

export default function FilterMenu({ name, options, selected, onChange, language = 'ko', allLabel = language === 'en' ? 'All' : '전체', includeAll = true }: {
  name: string;
  language?: 'en' | 'ko';
  options: readonly { id: string; name: string; muted?: boolean }[];
  selected?: string;
  onChange: (value: string) => void;
  allLabel?: string;
  includeAll?: boolean;
}) {
  const details = useRef<HTMLDetailsElement>(null);
  const trigger = useRef<HTMLElement>(null);
  const activeOption = options.find(option => option.id === selected);
  const label = activeOption?.name ?? allLabel;

  useEffect(() => {
    const closeOutside = (event: PointerEvent) => {
      const menu = details.current;
      if (menu?.open && event.target instanceof Node && !menu.contains(event.target)) menu.open = false;
    };
    document.addEventListener('pointerdown', closeOutside);
    return () => document.removeEventListener('pointerdown', closeOutside);
  }, []);

  const close = () => {
    if (details.current) details.current.open = false;
    trigger.current?.focus();
  };

  return <div className="live-filter-control">
    <span>{name}</span>
    <details className={'live-filter-menu' + (activeOption?.muted ? ' muted-selection' : '')} ref={details}
      onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
      }}
      onKeyDown={event => {
        if (event.key === 'Escape' && event.currentTarget.open) {
          event.preventDefault();
          close();
        }
      }}>
      <summary className="btn live-filter-trigger" ref={trigger} aria-label={language === 'en' ? `Select ${name}, ${label}` : `${name} 선택, ${label}`}>
        <span>{label}</span><ChevronDown aria-hidden="true"/>
      </summary>
      <div className="live-filter-options" role="group" aria-label={name + (language === 'en' ? ' filter' : ' 필터')} tabIndex={-1}>
        {(includeAll ? [{ id: '', name: allLabel }, ...options] : options).map((option, index, choices) => {
          const active = option.id === (activeOption?.id ?? '');
          const mutedStart = option.muted && !choices[index - 1]?.muted;
          return <button type="button" key={option.id}
            className={[option.muted && 'muted-option', mutedStart && 'muted-start'].filter(Boolean).join(' ') || undefined}
            aria-label={option.muted ? option.name + (language === 'en' ? ', no saved CFG' : ', 저장된 CFG 없음') : undefined}
            aria-pressed={active} onClick={() => {
            close();
            if (!active) onChange(option.id);
          }}>
            <span>{option.name}</span>{active && <Check size={15} aria-hidden="true"/>}
          </button>;
        })}
        {!includeAll && !options.length && <p className="live-filter-empty">{language === 'en' ? 'No options available.' : '선택할 항목이 없습니다.'}</p>}
      </div>
    </details>
  </div>;
}
