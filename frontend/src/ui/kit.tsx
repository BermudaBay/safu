import { blo } from 'blo';
import { cva, type VariantProps } from 'class-variance-authority';
import { Check, ChevronDown, Copy, Loader2, Moon, ShieldAlert, Sun, Users, X } from 'lucide-react';
import { createContext, isValidElement, cloneElement, useContext, useEffect, useRef, useState, type ComponentProps, type ReactElement, type ReactNode } from 'react';
import { toast } from 'sonner';
import { checksummed, cn } from '../lib/utils.ts';

export const ShellCtx = createContext<'web' | 'compact'>('web');
/** The user's address book name of an address on this chain. */
export const NamesCtx = createContext<(address: string) => string | undefined>(() => undefined);
const Nested = createContext(false);

/** Rows and lists lay out flat (border-separated) in the compact shell and inside a card or sheet. */
export function useFlat() {
  const compact = useContext(ShellCtx) === 'compact';
  return useContext(Nested) || compact;
}

/** A compact list not already inside a card or sheet: boxed as one card around its flat rows. */
export function useBoxed() {
  const compact = useContext(ShellCtx) === 'compact';
  return !useContext(Nested) && compact;
}

/** A card, tighter in the compact shell; a plain section inside another card or sheet. */
export function Card({ title, aside, className, children }: { title?: ReactNode; aside?: ReactNode; className?: string; children: ReactNode }) {
  const nested = useContext(Nested);
  const compact = useContext(ShellCtx) === 'compact';
  return (
    <section className={cn('flex min-w-0 flex-col gap-4', !nested && (compact ? 'card p-4' : 'card p-6'), className)}>
      {(title || aside) && (
        <div className="flex min-h-6 flex-wrap items-center justify-between gap-2">
          {title && <h2 className={nested ? 'section-label' : 'text-base font-semibold'}>{title}</h2>}
          {aside}
        </div>
      )}
      <Nested.Provider value={true}>{children}</Nested.Provider>
    </section>
  );
}

/** Cards side by side when the page is wide enough. */
export function Grid({ className, children }: { className?: string; children: ReactNode }) {
  const flat = useFlat();
  return <div className={cn('grid min-w-0 items-start', flat ? 'gap-4' : 'gap-6 @4xl/main:grid-cols-2', className)}>{children}</div>;
}

export const menuItem = 'flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-sm hover:bg-surface-soft';

/** A button opening a dropdown; closes on outside click and Escape. */
export function Menu({ label, trigger, align = 'start', className, buttonClassName, children }: {
  label: string; trigger: ReactNode; align?: 'start' | 'end'; className?: string; buttonClassName?: string; children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const click = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const key = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', click);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('mousedown', click);
      document.removeEventListener('keydown', key);
    };
  }, [open]);
  return (
    <div ref={ref} className={cn('relative min-w-0', className)}>
      <button type="button" aria-label={label} title={label} aria-expanded={open} onClick={() => setOpen(!open)} className={buttonClassName}>{trigger}</button>
      {open && (
        <div className={cn('card-raised absolute top-full z-40 mt-1.5 flex min-w-48 flex-col p-1.5', align === 'end' ? 'right-0' : 'left-0')}>
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

export const buttonVariants = cva(
  [
    'inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-md',
    'text-sm font-semibold transition-[color,background-color,border-color,opacity] outline-none',
    "[&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
    'focus-visible:ring-2 focus-visible:ring-ink focus-visible:ring-offset-2 focus-visible:ring-offset-background',
    'disabled:cursor-not-allowed disabled:opacity-40 disabled:shadow-none',
  ].join(' '),
  {
    variants: {
      variant: {
        primary: 'bg-primary text-primary-foreground hover:opacity-90 active:opacity-80',
        secondary: 'border border-border bg-surface text-ink hover:bg-surface-soft active:bg-surface-pressed',
        subtle: 'bg-surface-soft text-ink hover:bg-surface-pressed',
        ghost: 'text-body hover:bg-surface-soft hover:text-ink',
        destructive: 'bg-destructive text-destructive-foreground hover:opacity-90',
        link: 'h-auto rounded-none px-0 text-ink underline underline-offset-4 hover:opacity-70',
      },
      size: { sm: 'h-8 px-3 text-xs', default: 'h-10 px-4', lg: 'h-11 px-5', icon: 'size-10', 'icon-sm': 'size-8' },
    },
    defaultVariants: { variant: 'primary', size: 'default' },
  },
);

export function Button({
  className, variant, size, busy, children, disabled, ...props
}: ComponentProps<'button'> & VariantProps<typeof buttonVariants> & { busy?: boolean }) {
  return (
    <button type="button" className={cn(buttonVariants({ variant, size, className }))} disabled={disabled || busy} {...props}>
      {busy && <Loader2 className="animate-spin" />}
      {children}
    </button>
  );
}

export function Field({
  label, error, hint, aside, className, children, htmlFor,
}: { label: string; error?: string | null; hint?: ReactNode; aside?: ReactNode; className?: string; children: ReactNode; htmlFor?: string }) {
  const msgId = htmlFor ? `${htmlFor}-msg` : undefined;
  const control = isValidElement(children)
    ? cloneElement(children as ReactElement<Record<string, unknown>>, {
        'aria-describedby': msgId && (error || hint) ? msgId : undefined,
        'aria-invalid': error ? true : undefined,
      })
    : children;
  const frame = (
    <div className={cn('relative rounded-md border bg-surface transition-colors', error ? 'border-danger-ink' : 'border-border focus-within:border-ink')}>
      <label htmlFor={htmlFor} className={cn('absolute -top-[0.4rem] left-2.5 bg-surface px-1 text-xs leading-none', error ? 'text-danger-ink' : 'text-body')}>
        {label}
      </label>
      <div className="flex items-center gap-2 px-3 py-[9px]"><div className="flex min-w-0 flex-1">{control}</div></div>
    </div>
  );
  return (
    <div className={className}>
      {aside ? <div className="flex items-center gap-2"><div className="min-w-0 flex-1">{frame}</div>{aside}</div> : frame}
      {error ? (
        <p id={msgId} role="alert" className="mt-1.5 text-xs leading-relaxed text-danger-ink">{error}</p>
      ) : hint ? (
        <p id={msgId} className="mt-1.5 text-xs leading-relaxed text-body">{hint}</p>
      ) : null}
    </div>
  );
}

const inputCls = 'w-full min-w-0 bg-transparent text-sm leading-5 text-ink outline-none placeholder:text-mute disabled:cursor-not-allowed disabled:text-mute';

export function Input({ className, mono, ...props }: ComponentProps<'input'> & { mono?: boolean }) {
  return <input spellCheck={false} autoComplete="off" className={cn(inputCls, mono && 'text-address', className)} {...props} />;
}

export function Textarea({ className, mono, ...props }: ComponentProps<'textarea'> & { mono?: boolean }) {
  return <textarea spellCheck={false} rows={3} className={cn(inputCls, 'resize-y', mono && 'text-address', className)} {...props} />;
}

export function Select({ className, children, ...props }: ComponentProps<'select'>) {
  return (
    <span className="relative inline-flex w-full items-center">
      <select
        className={cn(
          'h-10 w-full appearance-none rounded-md border border-border bg-surface py-2 pl-3 pr-9 text-sm text-ink outline-none transition-colors focus:border-ink disabled:cursor-not-allowed disabled:text-mute',
          className,
        )}
        {...props}
      >
        {children}
      </select>
      <ChevronDown aria-hidden className="pointer-events-none absolute right-3 size-4 text-mute" />
    </span>
  );
}

const interactive = 'button, a[href], [role="button"], label, summary';

/**
 * Click (or Enter) copies the address, as Safe{Wallet}'s addresses do, with the grab cursor. Inside a button or link the
 * click stays theirs (pass copy={false} there, so no nested button is announced either).
 */
export function useCopyAddress(address: string) {
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(checksummed(address));
      toast.success('Copied to clipboard', { duration: 1500 });
    } catch {
      toast.error('Could not copy');
    }
  };
  return {
    role: 'button',
    tabIndex: 0,
    className: 'cursor-grab rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ink active:cursor-grabbing',
    onClick: (e: React.MouseEvent<HTMLElement>) => {
      if (e.currentTarget.parentElement?.closest(interactive)) return;
      e.stopPropagation();
      void copy();
    },
    onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault();
      e.stopPropagation();
      void copy();
    },
  };
}

/** An address (its saved name first, unless `named` is false); the address itself is always shown, and a click copies it. */
export function AddressText({ address, lead = 6, tail = 6, truncate = false, named = true, copy = true, className }: {
  address: string; lead?: number; tail?: number; truncate?: boolean; named?: boolean; copy?: boolean; className?: string;
}) {
  const nameOf = useContext(NamesCtx);
  const { className: copyCls, ...copyProps } = useCopyAddress(address);
  if (!address) return null;
  const shown = checksummed(address);
  const name = named ? nameOf(shown) : undefined;
  const title = name ? `${name}: ${shown}` : shown;
  return (
    <span {...(copy ? copyProps : {})} className={cn('text-address', copy && copyCls, className)} title={copy ? `${title} (click to copy)` : title}>
      {name && <bdi className="mr-1.5 inline-block max-w-[12rem] truncate align-bottom font-sans font-semibold text-ink">{name}</bdi>}
      <span className="font-semibold text-ink">{shown.slice(0, lead)}</span>
      <span className="text-mute">{truncate ? '…' : shown.slice(lead, shown.length - tail)}</span>
      <span className="font-semibold text-ink">{shown.slice(-tail)}</span>
    </span>
  );
}

export function CopyButton({ value, label = 'Copy', className, icon }: { value: string; label?: string; className?: string; icon?: ReactNode }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(checksummed(value));
          setCopied(true);
          setTimeout(() => setCopied(false), 1400);
        } catch {}
      }}
      className={cn('rounded p-1 text-mute transition-colors hover:bg-surface-soft hover:text-ink', className)}
    >
      {copied ? <Check className="size-3.5 text-confirm-done-ink" strokeWidth={3} /> : icon ?? <Copy className="size-3.5" />}
    </button>
  );
}

export function Blockie({ address, size = 32, className }: { address?: string | null; size?: number; className?: string }) {
  const style = { width: size, height: size };
  if (!address || !/^0x[0-9a-fA-F]{40}$/.test(address)) {
    return <span aria-hidden className={cn('inline-block shrink-0 rounded-full bg-surface-pressed', className)} style={style} />;
  }
  return <img src={blo(address as `0x${string}`, size)} width={size} height={size} alt="" aria-hidden className={cn('inline-block shrink-0 rounded-full', className)} style={style} />;
}

/** The one modal: centred on the web shell, a bottom sheet in the compact shell. */
export function Sheet({ title, onClose, locked, children }: { title: string; onClose: () => void; locked?: boolean; children: ReactNode }) {
  const compact = useContext(ShellCtx) === 'compact';
  const panel = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const lockedRef = useRef(locked);
  lockedRef.current = locked;
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    panel.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !lockedRef.current) close.current();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      if (opener?.isConnected) opener.focus();
    };
  }, []);
  return (
    <div
      className={cn('fixed inset-0 z-50 flex bg-scrim', compact ? 'items-end' : 'items-center justify-center p-4')}
      onClick={() => !locked && onClose()}
    >
      <div
        ref={panel}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(e) => e.stopPropagation()}
        className={cn(
          'card-raised flex w-full flex-col overflow-y-auto outline-none',
          compact ? 'sheet-rise max-h-[92%] rounded-b-none rounded-t-2xl p-4' : 'max-h-[90dvh] max-w-lg p-6',
        )}
      >
        <div className="mb-4 flex items-center justify-between gap-3">
          <h2 className={compact ? 'text-sm' : 'text-base'}>{title}</h2>
          <button type="button" aria-label="Close" disabled={locked} onClick={onClose} className="rounded p-1 text-mute hover:bg-surface-soft hover:text-ink">
            <X className="size-4" />
          </button>
        </div>
        <Nested.Provider value={true}>{children}</Nested.Provider>
      </div>
    </div>
  );
}

export type TabItem<T extends string> = { value: T; label: string; badge?: number };

export function Tabs<T extends string>({ items, value, onChange, className }: { items: readonly TabItem<T>[]; value: T; onChange: (v: T) => void; className?: string }) {
  return (
    <div role="tablist" className={cn('no-scrollbar flex items-center gap-1 overflow-x-auto border-b border-border', className)}>
      {items.map((item) => {
        const active = item.value === value;
        return (
          <button
            key={item.value}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(item.value)}
            className={cn(
              'relative flex shrink-0 items-center gap-2 px-3 pb-2.5 pt-2 text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ink',
              active ? 'font-semibold text-ink' : 'font-medium text-body hover:text-ink',
            )}
          >
            {item.label}
            {!!item.badge && <span className="rounded-full bg-surface-soft px-1.5 py-0.5 text-xs font-semibold text-body">{item.badge}</span>}
            {active && <span aria-hidden className="absolute inset-x-0 -bottom-px h-0.5 rounded-full bg-ink" />}
          </button>
        );
      })}
    </div>
  );
}

export function Segmented<T extends string>({ items, value, onChange, className }: { items: readonly TabItem<T>[]; value: T; onChange: (v: T) => void; className?: string }) {
  return (
    <div role="tablist" className={cn('inline-flex items-center gap-1 rounded-full bg-surface-soft p-1', className)}>
      {items.map((item) => {
        const active = item.value === value;
        return (
          <button
            key={item.value}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(item.value)}
            className={cn(
              'rounded-full px-3.5 py-1.5 text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ink',
              active ? 'bg-ink font-semibold text-on-ink shadow-pill' : 'font-medium text-body hover:text-ink',
            )}
          >
            {item.label}
          </button>
        );
      })}
    </div>
  );
}

export function ConfirmationsChip({ count, threshold, className }: { count: number; threshold: number; className?: string }) {
  const done = count >= threshold;
  return (
    <span
      aria-label={`${count} of ${threshold} signatures`}
      className={cn(
        'inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full px-2 text-sm font-bold tabular-nums tracking-[0.4px]',
        done ? 'bg-confirm-done-bg text-confirm-done-ink' : 'bg-confirm-wait-bg text-confirm-wait-ink',
        className,
      )}
    >
      {done ? <Check className="size-3.5" aria-hidden /> : <Users className="size-3.5" aria-hidden />}
      <span aria-hidden>{count}/{threshold}</span>
    </span>
  );
}

const chipTone = {
  neutral: 'bg-surface-soft text-body',
  brand: 'bg-ink font-semibold text-on-ink',
  warn: 'bg-surface-soft font-medium text-warning-ink',
  ok: 'bg-confirm-done-bg font-medium text-confirm-done-ink',
};

export function Chip({ tone = 'neutral', className, children }: { tone?: keyof typeof chipTone; className?: string; children: ReactNode }) {
  return <span className={cn('inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1 text-xs', chipTone[tone], className)}>{children}</span>;
}

export function Notice({ tone = 'info', title, children, className }: { tone?: 'info' | 'warn'; title?: ReactNode; children?: ReactNode; className?: string }) {
  return (
    <div className={cn('rounded-lg border p-4', tone === 'warn' ? 'border-warning/30 bg-warning/5' : 'border-border bg-surface-soft', className)}>
      {title && (
        <p className="flex items-center gap-2 text-sm font-semibold">
          {tone === 'warn' && <ShieldAlert className="size-4 shrink-0 text-warning" />}
          {title}
        </p>
      )}
      {children && <div className={cn('text-sm leading-relaxed text-body', title && 'mt-1.5')}>{children}</div>}
    </div>
  );
}

export function Loading({ label = 'Loading…', className }: { label?: string; className?: string }) {
  return (
    <div className={cn('flex items-center justify-center gap-2 px-4 py-10 text-sm text-body', className)}>
      <Loader2 className="size-4 animate-spin" />
      {label}
    </div>
  );
}

const BERMUDA_MARK = '9.4 32.9 54.9 42 42.1 6.2 9.4 32.9';
const BERMUDA_TYPE = [
  'M89.4,16.6c-.6-.9-1.5-1.5-2.5-2-1-.5-2.2-.8-3.4-.8h-5.8l1.5-7.4h-9.7l-7.2,35.5h16.1c1.3,0,2.6-.2,3.8-.7,1.1-.5,2.2-1.1,3-1.9.9-.8,1.6-1.7,2.2-2.7.6-1,1-2.1,1.3-3.1l2.2-10.8c.2-1.1.2-2.2,0-3.2-.2-1.1-.6-2.1-1.3-2.9ZM78.3,35.9h-5.1l3.2-16.1h5.1l-3.2,16.1Z',
  'M116.5,30.8l1.6-8.1c.2-1.1.2-2.2,0-3.3-.2-1.1-.7-2-1.3-2.9-.6-.9-1.5-1.5-2.5-2-1-.5-2.2-.8-3.4-.8h-6.9c-1.2,0-2.3.3-3.5.8-1.1.5-2.1,1.1-3.1,1.9-.9.8-1.7,1.7-2.4,2.7-.6,1-1.1,2.1-1.3,3.2l-2.1,10.6c-.2,1.1-.2,2.1,0,3.3.3,1.1.7,2,1.4,2.9.6.8,1.4,1.5,2.4,2,1,.5,2.1.8,3.4.8h6.9c1.1,0,2.2-.2,3.3-.7,1.1-.5,2.1-1.1,3.1-1.8,1-.8,1.8-1.7,2.5-2.6.7-1,1.2-2.1,1.4-3.2l.2-1.4h-6l-.2,1c0,.4-.2.7-.4,1-.2.3-.6.6-1,.9-.4.3-.8.5-1.2.6-.4.1-.8.2-1.2.2h-5.5l1-5.1h14.8ZM104,19.7h5l-1,5.1h-5l1-5.1Z',
  'M142.2,19.7l1.2-5.9h-1.4c-2,0-3.8.2-5.3.6-1.5.4-2.8.8-3.9,1.3-.4.2-.7.3-1,.5l.5-2.4h-9.8l-5.7,28.1h9.8l3.8-18.5.6-.4c.6-.4,1.4-.8,2.4-1.3,1-.5,2.2-.9,3.6-1.3,1.3-.4,2.8-.6,4.4-.6h.9Z',
  'M181.8,16.6c-.6-.8-1.5-1.5-2.4-2-1-.5-2.1-.8-3.3-.8h-30.6l-5.7,28.1h9.8l4.5-22.1h5.1l-4.5,22.1h9.8l4.5-22.1h5.1l-4.5,22.1h9.8l3.9-19.2c.2-1.1.2-2.2,0-3.2-.2-1.1-.7-2-1.3-2.8Z',
  'M202.7,13.8l-4.5,22.1h-5.1l4.5-22.1h-9.8l-3.9,19.2c-.2,1.2-.3,2.3,0,3.4.2,1.1.7,2.1,1.4,2.9.7.8,1.5,1.5,2.6,1.9,1,.4,2.1.7,3.4.7h15.5l5.7-28.1h-9.8Z',
  'M231.6,6.4l-1.5,7.4h-6.3c-1.1,0-2.3.3-3.4.7-1.1.5-2.2,1.1-3.1,1.8-1,.7-1.8,1.6-2.5,2.6-.7,1-1.2,2.1-1.4,3.2l-2.2,10.8c-.2,1.1-.2,2.3.1,3.4.3,1,.8,2,1.5,2.8.7.8,1.5,1.4,2.5,2,1,.5,2.1.7,3.2.7h15.5l7.2-35.5h-9.8ZM225.7,35.9h-5.1l3.2-16.1h5.1l-3.2,16.1Z',
  'M265.4,19.5c-.2-1.1-.6-2.1-1.3-2.9-.6-.9-1.5-1.6-2.5-2-1-.5-2.2-.8-3.6-.8h-6.9c-2.9,0-5.2.7-6.9,2.1-1.5,1.2-2.5,2.7-3,4.5l-.4,1.5h6l.3-.7c.2-.4.4-.7.7-.9.4-.2,1.1-.5,2.8-.5h5.7l-.5,2.5h-6.4c-1.1,0-2.2.2-3.3.6-1.1.4-2,.9-3,1.6-.9.7-1.7,1.5-2.3,2.4-.7,1-1.2,2-1.4,3.1l-.6,2.9c-.2,1.3-.2,2.5,0,3.6.2,1.1.7,2.1,1.4,2.9.7.8,1.5,1.4,2.5,1.8,1,.4,2.1.6,3.2.6h15.7l3.8-19.1c.2-1.1.3-2.2,0-3.3ZM253,35.9h-5.1l1.5-7.6h5.1l-1.5,7.6Z',
];

/** The Bermuda logo with the product name below; `iconOnly` shows just the mark. */
export function Wordmark({ className, iconOnly }: { className?: string; iconOnly?: boolean }) {
  if (iconOnly) {
    return (
      <svg viewBox="8 5 48 38" className={cn('h-6 w-auto text-ink', className)} fill="currentColor" role="img" aria-label="Bermuda PQAI Safu">
        <polygon points={BERMUDA_MARK} />
      </svg>
    );
  }
  return (
    <span className={cn('inline-flex flex-col items-stretch text-ink', className)}>
      <svg viewBox="0 0 275 48.2" className="h-[30px] w-auto" fill="currentColor" role="img" aria-label="Bermuda">
        <polygon points={BERMUDA_MARK} />
        {BERMUDA_TYPE.map((d) => <path key={d.slice(0, 12)} d={d} />)}
      </svg>
      {/* Letters spread across the logo's ink width (viewBox ink spans x 9.4 to 265.7 of 275). */}
      <span aria-hidden className="mt-1.5 flex justify-between px-[3.4%] text-[17px] font-semibold uppercase leading-none text-mute">
        {[...'PQAI Safu'].map((ch, i) => <span key={i}>{ch === ' ' ? '\u00a0' : ch}</span>)}
      </span>
      <span className="sr-only">PQAI Safu</span>
    </span>
  );
}

export function ThemeToggle({ theme, toggle, className }: { theme: 'light' | 'dark'; toggle: () => void; className?: string }) {
  const label = `Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`;
  return (
    <button
      type="button"
      onClick={toggle}
      aria-label={label}
      title={label}
      className={cn('flex size-10 shrink-0 items-center justify-center rounded-full bg-surface-soft text-body transition-colors hover:bg-surface-pressed hover:text-ink', className)}
    >
      {theme === 'dark' ? <Moon className="size-4" /> : <Sun className="size-4" />}
    </button>
  );
}

/** Label/value rows. */
export function Rows({ rows, className }: { rows: [string, ReactNode][]; className?: string }) {
  return (
    <dl className={cn('grid grid-cols-[6.5rem_minmax(0,1fr)] gap-x-3 gap-y-2 text-sm', className)}>
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-mute">{k}</dt>
          <dd className="min-w-0 break-words">{v}</dd>
        </div>
      ))}
    </dl>
  );
}
