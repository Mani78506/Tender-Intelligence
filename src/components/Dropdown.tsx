import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ComponentType, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown } from 'lucide-react';

export interface DropdownOption<T extends string> {
  value: T;
  label: string;
  /** Short label shown on the trigger button (defaults to label). */
  short?: string;
  hint?: string;
  count?: number;
  /** Renders a divider above this option. */
  divider?: boolean;
}

interface DropdownProps<T extends string> {
  label: string;
  value: T;
  options: DropdownOption<T>[];
  onChange: (value: T) => void;
  icon?: ComponentType<{ className?: string }>;
  /** Value considered "no filter" — any other value gets the active (indigo) style. */
  defaultValue?: T;
  align?: 'left' | 'right';
  size?: 'md' | 'sm';
  className?: string;
  menuWidth?: number;
  /** Prefix shown before the value on the trigger, e.g. "Sort:". */
  prefix?: string;
}

/**
 * Accessible custom select: click / Enter / Space / ↓ opens, ↑↓ Home End move, Enter selects,
 * Esc or outside click closes and returns focus. Menu is portalled so it is never clipped.
 */
export function Dropdown<T extends string>({
  label, value, options, onChange, icon: Icon, defaultValue, align = 'left', size = 'md', className = '', menuWidth, prefix,
}: DropdownProps<T>) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [pos, setPos] = useState<{ top: number; left: number; width: number } | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLUListElement>(null);
  const id = useId();

  const selectedIndex = Math.max(0, options.findIndex((o) => o.value === value));
  const selected = options[selectedIndex];
  const isFiltered = defaultValue !== undefined && value !== defaultValue;

  const place = useCallback(() => {
    const r = btnRef.current?.getBoundingClientRect();
    if (!r) return;
    const width = Math.max(menuWidth ?? 0, r.width);
    const left = align === 'right' ? r.right - width : r.left;
    setPos({ top: r.bottom + 6, left: Math.max(8, Math.min(left, window.innerWidth - width - 8)), width });
  }, [align, menuWidth]);

  const openMenu = () => {
    setActive(selectedIndex);
    place();
    setOpen(true);
  };
  const close = (focus = true) => {
    setOpen(false);
    if (focus) btnRef.current?.focus();
  };
  const choose = (i: number) => {
    const opt = options[i];
    if (opt) onChange(opt.value);
    close();
  };

  useLayoutEffect(() => {
    if (open) menuRef.current?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!menuRef.current?.contains(t) && !btnRef.current?.contains(t)) close(false);
    };
    const onMove = () => place();
    document.addEventListener('mousedown', onDown);
    window.addEventListener('resize', onMove);
    window.addEventListener('scroll', onMove, true);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('resize', onMove);
      window.removeEventListener('scroll', onMove, true);
    };
  }, [open, place]);

  useEffect(() => {
    if (open) menuRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [active, open]);

  const onMenuKey = (e: ReactKeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(a + 1, options.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
    else if (e.key === 'Home') { e.preventDefault(); setActive(0); }
    else if (e.key === 'End') { e.preventDefault(); setActive(options.length - 1); }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); choose(active); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    else if (e.key === 'Tab') close(false);
  };

  const h = size === 'sm' ? 'h-7 text-[12px] px-2.5 rounded-md' : 'h-9 text-[13px] px-3 rounded-lg';

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        title={label}
        onClick={() => (open ? close() : openMenu())}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); openMenu(); }
        }}
        className={`inline-flex shrink-0 items-center gap-2 border font-medium whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-indigo-500/20 ${h} ${
          isFiltered
            ? 'border-indigo-300 bg-indigo-50 text-indigo-800 hover:bg-indigo-100/70'
            : open
              ? 'border-slate-300 bg-slate-50 text-slate-900'
              : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-50'
        } ${className}`}
      >
        {Icon && <Icon className={`h-4 w-4 shrink-0 ${isFiltered ? 'text-indigo-500' : 'text-slate-400'}`} />}
        <span className="min-w-0 flex-1 truncate text-left">
          {prefix && <span className="mr-1 font-normal text-slate-400">{prefix}</span>}
          {selected?.short ?? selected?.label}
        </span>
        {selected?.count !== undefined && (
          <span className={`dd-count rounded px-1 font-mono text-[10.5px] tabular-nums ${isFiltered ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-500'}`}>
            {selected.count.toLocaleString('en-IN')}
          </span>
        )}
        <ChevronDown className={`h-3.5 w-3.5 shrink-0 opacity-60 transition-transform duration-150 ${open ? 'rotate-180' : ''}`} />
      </button>

      {open &&
        pos &&
        createPortal(
          <ul
            ref={menuRef}
            id={id}
            role="listbox"
            aria-label={label}
            aria-activedescendant={`${id}-${active}`}
            tabIndex={-1}
            onKeyDown={onMenuKey}
            style={{ top: pos.top, left: pos.left, width: pos.width }}
            className="fixed z-[60] max-h-[60vh] overflow-y-auto rounded-lg border border-slate-200 bg-white p-1 shadow-[0_10px_30px_-8px_rgba(15,23,42,0.25)] outline-none animate-[dd-in_120ms_ease-out]"
          >
            {options.map((opt, i) => {
              const isSel = opt.value === value;
              const isAct = i === active;
              return (
                <li key={opt.value} className={opt.divider ? 'mt-1 border-t border-slate-100 pt-1' : ''}>
                  <div
                    id={`${id}-${i}`}
                    data-index={i}
                    role="option"
                    aria-selected={isSel}
                    onMouseEnter={() => setActive(i)}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => choose(i)}
                    className={`flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-[13px] ${
                      isAct ? 'bg-slate-100 text-slate-900' : 'text-slate-700'
                    } ${isSel ? 'font-semibold' : ''}`}
                  >
                    <Check className={`h-3.5 w-3.5 shrink-0 ${isSel ? 'text-indigo-600' : 'invisible'}`} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{opt.label}</span>
                      {opt.hint && <span className="block truncate text-[11px] font-normal text-slate-400">{opt.hint}</span>}
                    </span>
                    {opt.count !== undefined && (
                      <span className={`font-mono text-[11px] tabular-nums ${opt.count === 0 ? 'text-slate-300' : 'text-slate-400'}`}>
                        {opt.count.toLocaleString('en-IN')}
                      </span>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>,
          document.body
        )}
    </>
  );
}
