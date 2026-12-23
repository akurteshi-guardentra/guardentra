import React from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown } from 'lucide-react';
import { cn } from '../../lib/utils';

export type SelectMenuOption = { value: string; label: string; disabled?: boolean };

type SelectMenuProps = {
  value: string;
  onChange: (value: string) => void;
  options: SelectMenuOption[];
  /** Accessible name when no visible <label htmlFor> points at `id`. */
  'aria-label'?: string;
  'aria-labelledby'?: string;
  id?: string;
  disabled?: boolean;
  /** Classes for the wrapper (width, margin). */
  className?: string;
  /** Sends the value with a surrounding <form>, like a native select would. */
  name?: string;
  'data-testid'?: string;
};

/**
 * The one dropdown list for the product: a button that opens a styled list
 * (WAI-ARIA "select-only combobox"). Arrow keys, Home, End, Enter, Space,
 * Escape and typing the first letters all work; focus stays on the button.
 */
export function SelectMenu({
  value,
  onChange,
  options,
  id,
  disabled = false,
  className,
  name,
  ...rest
}: SelectMenuProps) {
  const reactId = React.useId();
  const listId = `${reactId}-list`;
  const buttonId = id ?? `${reactId}-button`;
  const [open, setOpen] = React.useState(false);
  const selectedIndex = Math.max(0, options.findIndex((o) => o.value === value));
  const [activeIndex, setActiveIndex] = React.useState(selectedIndex);
  const wrapperRef = React.useRef<HTMLDivElement>(null);
  const listRef = React.useRef<HTMLUListElement>(null);
  const buttonRef = React.useRef<HTMLButtonElement>(null);
  const typed = React.useRef({ text: '', at: 0 });
  // The list is drawn on top of the page (not inside the card or dialog that
  // holds the button), so a short card or a scrolling panel cannot cut it off.
  const [box, setBox] = React.useState<React.CSSProperties | null>(null);

  const place = React.useCallback(() => {
    const rect = buttonRef.current?.getBoundingClientRect();
    if (!rect) return;
    // Rows are 44 px on a phone (touch) and 36 px from the sm breakpoint up.
    const rowHeight = window.innerWidth < 640 ? 44 : 36;
    const wanted = Math.min(264, options.length * rowHeight + 10);
    const below = window.innerHeight - rect.bottom - 8;
    const above = rect.top - 8;
    const openUp = below < wanted && above > below;
    setBox({
      position: 'fixed',
      minWidth: rect.width,
      maxWidth: window.innerWidth - 16,
      maxHeight: Math.max(120, Math.min(264, openUp ? above : below)),
      // A list wider than its button grows toward the side with more room.
      ...(rect.left + rect.width / 2 > window.innerWidth / 2
        ? { right: Math.max(8, window.innerWidth - rect.right) }
        : { left: Math.max(8, rect.left) }),
      ...(openUp ? { bottom: window.innerHeight - rect.top + 4 } : { top: rect.bottom + 4 }),
    });
  }, [options.length]);

  React.useLayoutEffect(() => {
    if (!open) return;
    place();
    // The list follows the button while the page or a panel scrolls.
    const onMove = (event: Event) => {
      if (event.target instanceof Node && listRef.current?.contains(event.target)) return;
      place();
    };
    window.addEventListener('scroll', onMove, true);
    window.addEventListener('resize', onMove);
    return () => {
      window.removeEventListener('scroll', onMove, true);
      window.removeEventListener('resize', onMove);
    };
  }, [open, place]);

  const selected = options[selectedIndex];

  const openList = (index = selectedIndex) => {
    if (disabled) return;
    setActiveIndex(index);
    setOpen(true);
  };

  const choose = (index: number) => {
    const option = options[index];
    if (disabled || !option || option.disabled) return;
    setOpen(false);
    if (option.value !== value) onChange(option.value);
  };

  const step = (from: number, delta: 1 | -1) => {
    let next = from;
    for (let i = 0; i < options.length; i += 1) {
      next = Math.min(options.length - 1, Math.max(0, next + delta));
      if (!options[next]?.disabled) return next;
      if (next === 0 || next === options.length - 1) break;
    }
    return from;
  };

  // Close on a press outside the control.
  React.useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (wrapperRef.current?.contains(target) || listRef.current?.contains(target)) return;
      setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  // Keep the highlighted option in view.
  React.useEffect(() => {
    if (!open) return;
    const node = listRef.current?.children[activeIndex] as HTMLElement | undefined;
    node?.scrollIntoView?.({ block: 'nearest' });
  }, [open, activeIndex]);

  const onKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    const { key } = event;
    if (key === 'Escape') {
      if (open) {
        // Only this list closes; a dialog around it stays open.
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
      }
      return;
    }
    if (key === 'Tab') {
      setOpen(false);
      return;
    }
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      event.preventDefault();
      if (!open) openList();
      else setActiveIndex((i) => step(i, key === 'ArrowDown' ? 1 : -1));
      return;
    }
    if (key === 'Home' || key === 'End') {
      event.preventDefault();
      const edge = Math.min(options.length - 1, Math.max(0, key === 'Home' ? step(-1, 1) : step(options.length, -1)));
      if (!open) openList(edge);
      else setActiveIndex(edge);
      return;
    }
    if (key === 'Enter' || key === ' ') {
      event.preventDefault();
      if (open) choose(activeIndex);
      else openList();
      return;
    }
    if (key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const now = Date.now();
      typed.current.text = now - typed.current.at > 700 ? key : typed.current.text + key;
      typed.current.at = now;
      const needle = typed.current.text.toLowerCase();
      const match = options.findIndex((o) => !o.disabled && o.label.toLowerCase().startsWith(needle));
      if (match >= 0) {
        if (open) setActiveIndex(match);
        else choose(match);
      }
    }
  };

  return (
    <div ref={wrapperRef} className={cn('relative inline-block max-w-full text-left', className)}>
      {name && <input type="hidden" name={name} value={value} />}
      <button
        type="button"
        ref={buttonRef}
        id={buttonId}
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={open ? `${reactId}-opt-${activeIndex}` : undefined}
        aria-label={rest['aria-label']}
        aria-labelledby={rest['aria-labelledby']}
        data-testid={rest['data-testid']}
        data-value={value}
        disabled={disabled}
        onClick={() => (open ? setOpen(false) : openList())}
        onKeyDown={onKeyDown}
        className={cn(
          'flex h-11 w-full items-center justify-between gap-2 rounded-md border border-white/15 bg-surface-raised px-3 text-sm text-white transition-colors sm:h-9 hover:border-white/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text disabled:cursor-not-allowed disabled:opacity-60',
          open && 'border-primary-text/60',
        )}
      >
        <span className="truncate">{selected?.label ?? ''}</span>
        <ChevronDown
          className={cn('h-4 w-4 shrink-0 text-slate-400 transition-transform', open && 'rotate-180')}
          aria-hidden="true"
        />
      </button>
      {open && box && createPortal(
        <ul
          ref={listRef}
          id={listId}
          role="listbox"
          aria-label={rest['aria-label']}
          // With a <label htmlFor> the button carries the name, so the list borrows it.
          aria-labelledby={rest['aria-labelledby'] ?? (rest['aria-label'] ? undefined : buttonId)}
          style={box}
          className="custom-scrollbar z-[100] overflow-y-auto rounded-lg border border-white/15 bg-surface-raised p-1 text-left shadow-xl shadow-black/50"
        >
          {options.map((option, index) => {
            const isSelected = option.value === value;
            return (
              <li
                key={option.value}
                id={`${reactId}-opt-${index}`}
                role="option"
                aria-selected={isSelected}
                aria-disabled={option.disabled || undefined}
                // Keep focus on the button so the keyboard keeps working.
                onMouseDown={(event) => event.preventDefault()}
                onMouseEnter={() => !option.disabled && setActiveIndex(index)}
                onClick={() => choose(index)}
                className={cn(
                  'flex min-h-11 cursor-pointer items-center justify-between gap-3 whitespace-nowrap rounded-md px-3 py-1.5 text-sm text-slate-200 sm:min-h-9',
                  index === activeIndex && 'bg-white/10 text-white',
                  isSelected && 'font-medium text-white',
                  option.disabled && 'cursor-not-allowed opacity-50',
                )}
              >
                <span>{option.label}</span>
                {isSelected && <Check className="h-4 w-4 shrink-0 text-primary-text" aria-hidden="true" />}
              </li>
            );
          })}
        </ul>,
        document.body,
      )}
    </div>
  );
}
