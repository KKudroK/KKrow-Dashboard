import { useEffect, useRef } from 'react';
import { Check, ChevronDown } from 'lucide-react';

export type FilterMenuProps = {
  name: string;
  language?: 'en' | 'ko';
  options: readonly { id: string; name: string; muted?: boolean }[];
  selected?: string;
  onChange: (value: string) => void;
  allLabel?: string;
  hideLabel?: boolean;
  includeAll?: boolean;
  disabled?: boolean;
  align?: 'left' | 'right';
};

export default function FilterMenu({
  name, options, selected, onChange, language = 'ko', live = false,
  allLabel = language === 'en' && !live ? 'All' : '전체',
  hideLabel = false, includeAll = true, disabled = false, align = 'right',
}: FilterMenuProps & { live?: boolean }) {
  const details = useRef<HTMLDetailsElement>(null);
  const trigger = useRef<HTMLElement>(null);
  const activeOption = options.find(option => option.id === selected);
  const label = activeOption ? activeOption.name || 'N/A' : allLabel;
  const english = language === 'en';
  const choices = includeAll ? [{ id: '', name: allLabel }, ...options] : options;
  const activeId = activeOption?.id ?? (live && !includeAll ? undefined : '');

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

  return <div className={'live-filter-control' + (hideLabel ? ' live-filter-compact' : '') + (align === 'left' ? ' live-filter-left' : '')}>
    {!hideLabel && <span>{name}</span>}
    <details className={'live-filter-menu' + (disabled ? ' is-disabled' : '') + (activeOption?.muted ? ' muted-selection' : '')} ref={details}
      onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
      }}
      onKeyDown={event => {
        if (event.key === 'Escape' && event.currentTarget.open) {
          event.preventDefault();
          close();
        }
      }}>
      <summary className="btn live-filter-trigger" ref={trigger}
        aria-label={english ? `Select ${live ? name.toLowerCase() : name}, ${label}` : `${name} 선택, ${label}`}
        aria-disabled={disabled || undefined}
        onClick={event => { if (disabled) event.preventDefault(); }}>
        <span title={live ? label : undefined}>{label}</span><ChevronDown size={live ? 14 : undefined} aria-hidden="true"/>
      </summary>
      {!disabled && <div className="live-filter-options" role="group" aria-label={name + (english ? ' filter' : ' 필터')} tabIndex={-1}>
        {choices.map((option, index) => {
          const active = option.id === activeId;
          const mutedStart = option.muted && !choices[index - 1]?.muted;
          return <button type="button" key={option.id}
            className={[option.muted && 'muted-option', mutedStart && 'muted-start'].filter(Boolean).join(' ') || undefined}
            aria-label={option.muted ? (option.name || 'N/A') + (english ? ', no saved CFG' : ', 저장된 CFG 없음') : undefined}
            aria-pressed={active} onClick={() => {
            close();
            if (!active) onChange(option.id);
          }}>
            <span>{option.name || 'N/A'}</span>{active && <Check size={15} aria-hidden="true"/>}
          </button>;
        })}
        {!choices.length && <p className="live-filter-empty">{english ? 'No options available.' : '선택할 항목이 없습니다.'}</p>}
      </div>}
    </details>
  </div>;
}
