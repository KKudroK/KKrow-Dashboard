import { useEffect, useRef } from 'react';
import { Check, ChevronDown } from 'lucide-react';

export default function FilterMenu({ name, options, selected, onChange, allLabel = '전체' }: {
  name: string;
  options: readonly { id: string; name: string }[];
  selected?: string;
  onChange: (value: string) => void;
  allLabel?: string;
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
    <details className="live-filter-menu" ref={details}
      onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
      }}
      onKeyDown={event => {
        if (event.key === 'Escape' && event.currentTarget.open) {
          event.preventDefault();
          close();
        }
      }}>
      <summary className="btn live-filter-trigger" ref={trigger} aria-label={`${name} 선택, ${label}`}>
        <span>{label}</span><ChevronDown aria-hidden="true"/>
      </summary>
      <div className="live-filter-options" role="group" aria-label={name + ' 필터'}>
        {[{ id: '', name: allLabel }, ...options].map(option => {
          const active = option.id === (activeOption?.id ?? '');
          return <button type="button" key={option.id} aria-pressed={active} onClick={() => {
            close();
            if (!active) onChange(option.id);
          }}>
            <span>{option.name}</span>{active && <Check size={15} aria-hidden="true"/>}
          </button>;
        })}
      </div>
    </details>
  </div>;
}
