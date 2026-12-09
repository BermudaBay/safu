// Step-aware onboarding: where the user is in upgrading (or creating) a Safe, the step strip with the current step's
// action, and a highlight on what to click next.
import { deployments, keyOwnerOf } from '@safu/sdk';
import { ArrowRight, Check, X } from 'lucide-react';
import { createContext, useContext, useState, type ReactNode } from 'react';
import { isAddressEqual, type Hex } from 'viem';
import { useLocation } from 'wouter';
import { changesKeys, keyRegistered } from '../lib/registrations.ts';
import { useApp, useSafeOptional } from '../lib/state.tsx';
import { cn, sameHex } from '../lib/utils.ts';
import type { Route } from '../shells/parts.tsx';
import { Button, Card, Segmented } from './kit.tsx';

export type Target = 'key-connect' | 'wallet' | 'create-submit' | 'register' | 'propose' | 'nav-queue' | 'sign' | 'execute';
export type StepId = 'key' | 'wallet' | 'open' | 'create' | 'register' | 'propose' | 'sign' | 'execute';
type Track = 'migrate' | 'create';
type Step = { id: StepId; label: string; done: boolean; hint: string; go?: string };
type Guide = {
  track: Track;
  setTrack(t: Track): void;
  steps: Step[];
  current?: Step & { target?: Target };
  /** safeTxHash of the queued migration, if any. */
  migration?: Hex;
  hidden: boolean;
  setHidden(h: boolean): void;
};

const Ctx = createContext<Guide | null>(null);
export const useGuide = () => useContext(Ctx);

const HIDDEN = 'safu:guide-hidden';
const TRACK = 'safu:guide-track';
const store = {
  get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* storage off */ } },
};

export function GuideProvider({ route, children }: { route: Route; children: ReactNode }) {
  const app = useApp();
  const safe = useSafeOptional();
  const info = safe?.info;
  const [hidden, setHiddenState] = useState(() => store.get(HIDDEN) === '1');
  const [trackPick, setTrackPick] = useState<Track>(() => (store.get(TRACK) === 'create' ? 'create' : 'migrate'));
  const regs = safe?.registrations.data ?? [];
  const setHidden = (h: boolean) => { store.set(HIDDEN, h ? '1' : '0'); setHiddenState(h); };
  const setTrack = (t: Track) => { store.set(TRACK, t); setTrackPick(t); };

  const v = route.view;
  // Pages showing the guide card: it carries the key, wallet, open and create actions and points to the rest.
  const card = v === 'safes' || v === 'dashboard' || v === 'migrate';
  const at = (pages: Route['view'][], inPage: Target, nav?: Target) => (pages.includes(v) ? inPage : card ? undefined : nav);
  // The upgrade is entered from the guide card's Continue (Home) or Settings → Setup; its steps point at controls only
  // on its own page.
  const toMigrate = (inPage: Target) => (v === 'migrate' ? inPage : undefined);
  const wallet = app.wallet.address;
  const owner = !!wallet && !!info && info.owners.some((o) => sameHex(o.address, wallet));
  const track: Track = route.safe ? 'migrate' : trackPick;

  // A PQ Safe that keeps its keys needs no guide; a Safe route that is not a Safe keeps the user at "open".
  const upgrading = !!route.safe && !!info && changesKeys(info);
  const rekey = !!route.safe && !!info?.rekey;
  const keyOwner = rekey && app.account ? keyOwnerOf(info!, app.account) : undefined;
  const signer = rekey ? keyOwner : wallet;
  const mig = upgrading
    ? (safe?.txs ?? []).find((q) => !q.executed && q.tx.operation === 1 && isAddressEqual(q.tx.to, deployments.SafuMigration) && BigInt(q.tx.nonce) >= info!.nonce)
    : undefined;
  const mine = !!app.account && (rekey ? keyRegistered(info!, regs, app.account) : !!wallet && regs.some((r) => sameHex(r.signer, wallet) && sameHex(r.publicKey, app.account!.publicKey)));
  const sigs = mig?.signatures.length ?? 0;
  const signed = !!mig && !!signer && mig.signatures.some((s) => sameHex(s.owner, signer));
  const ready = !!mig && !!info && sigs >= info.threshold;
  const migrate = route.safe && `/safe/${route.safe}/migrate`;
  const setup = route.safe && `/safe/${route.safe}/settings`;
  const queue = route.safe && `/safe/${route.safe}/transactions`;
  const setupTab = v === 'settings' && !!route.safe && !route.kind;

  // The key is set up from the guide card's Start or in Settings → leanSPHINCS key (the default tab with no Safe open).
  const keyTab = v === 'settings' && (route.kind === 'key' || (!route.safe && !route.kind));
  const keyGo = route.safe ? `/safe/${route.safe}/settings/key` : '/settings/key';
  const key = { id: 'key', label: 'Key', done: !!app.account, hint: 'Create your leanSPHINCS key', target: keyTab ? 'key-connect' : undefined, go: keyGo } as const;
  const plan: (Step & { target?: Target })[] = track === 'create'
    ? [
        { id: 'wallet', label: 'Wallet', done: !!wallet, hint: 'A wallet pays the gas to deploy', target: 'wallet' },
        key,
        { id: 'create', label: 'Deploy', done: false, hint: 'Deploy your new Safe', target: v === 'create' ? 'create-submit' : undefined, go: '/create' },
      ]
    : [
        ...(rekey ? [] : [{
          id: 'wallet', label: 'Wallet', done: !!wallet && (!info || owner),
          hint: wallet ? 'Not an owner: switch wallet' : 'Connect a wallet that owns the Safe', target: 'wallet',
        } as const]),
        key,
        { id: 'open', label: 'Safe', done: !!route.safe && !!info, hint: route.safe && safe?.error ? `Not a Safe on ${app.chain.name}` : 'Open your Safe', go: '/' },
        rekey
          ? { id: 'register', label: 'Register', done: mine || !!mig, hint: 'Unlock your key to register it', target: keyTab ? 'key-connect' : undefined, go: keyGo }
          : { id: 'register', label: 'Register', done: mine || !!mig, hint: 'Register your key', target: toMigrate('register'), go: migrate },
        rekey
          ? { id: 'propose', label: 'Propose', done: !!mig, hint: 'Propose the upgrade', target: setupTab ? 'propose' : undefined, go: setup }
          : { id: 'propose', label: 'Propose', done: !!mig, hint: 'Propose the upgrade', target: toMigrate('propose'), go: migrate },
        {
          id: 'sign', label: 'Sign', done: ready,
          hint: `${signed ? 'Waiting for co-owners' : 'Sign the upgrade'}${info ? ` · ${sigs}/${info.threshold}` : ''}`,
          target: signed ? undefined : at(['migrate', 'transactions', 'dashboard'], 'sign', 'nav-queue'), go: queue,
        },
        { id: 'execute', label: 'Execute', done: false, hint: 'Execute the upgrade', target: at(['migrate', 'transactions', 'dashboard'], 'execute', 'nav-queue'), go: queue },
      ];
  const next = plan.find((s) => !s.done);
  const active = !(route.safe && info?.isPQ) || (rekey && (!app.account || !!keyOwner));
  const value: Guide = {
    track, setTrack, hidden, setHidden, migration: mig?.safeTxHash,
    steps: plan,
    current: active ? next : undefined,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** Highlights `children` with a short tip when the guide points at `at`; `flow` puts the tip below instead of over what
 *  follows; without `tip`, the ring alone (the page already names the step). */
export function Hint({ at, side = 'bottom', flow, tip = true, className, children }: { at?: Target; side?: 'bottom' | 'bottom-end' | 'right' | 'top' | 'top-end'; flow?: boolean; tip?: boolean; className?: string; children: ReactNode }) {
  const g = useGuide();
  const on = !!at && !!g && !g.hidden && g.current?.target === at;
  if (!on) return <>{children}</>;
  if (!tip) return <div className={cn('relative', className)}><div className="guide-ring rounded-md">{children}</div></div>;
  const pos = {
    bottom: 'left-0 top-full mt-2.5',
    'bottom-end': 'right-0 top-full mt-2.5',
    right: 'left-full top-1/2 ml-3 -translate-y-1/2',
    top: 'bottom-full left-0 mb-2.5',
    'top-end': 'bottom-full right-0 mb-2.5',
  }[side];
  const arrow = {
    bottom: '-top-1 left-4',
    'bottom-end': '-top-1 right-4',
    right: '-left-1 top-1/2 -translate-y-1/2',
    top: '-bottom-1 left-4',
    'top-end': '-bottom-1 right-4',
  }[side];
  return (
    <div className={cn('relative', flow && 'flex flex-col', className)}>
      <div className="guide-ring rounded-md">{children}</div>
      <div role="status" className={cn('z-50 flex w-60 items-start gap-2 rounded-lg bg-ink p-2.5 text-xs font-medium leading-snug text-on-ink shadow-raised', flow ? 'relative mt-2.5' : cn('absolute', pos))}>
        <span aria-hidden className={cn('absolute size-2.5 rotate-45 bg-ink', arrow)} />
        <span className="relative flex-1">{g!.current!.hint}</span>
        <button type="button" aria-label="Hide tips" title="Hide tips" onClick={() => g!.setHidden(true)} className="relative -m-0.5 rounded p-0.5 opacity-80 hover:opacity-100">
          <X className="size-3.5" />
        </button>
      </div>
    </div>
  );
}

const STAGES: Record<Track, { label: string; ids: StepId[] }[]> = {
  migrate: [
    { label: 'Set up', ids: ['wallet', 'key'] },
    { label: 'Your Safe', ids: ['open', 'register'] },
    { label: 'Upgrade', ids: ['propose', 'sign', 'execute'] },
  ],
  create: [
    { label: 'Set up', ids: ['wallet', 'key'] },
    { label: 'Create', ids: ['create'] },
  ],
};

/** Stages in a row, each listing its steps; steps with an action here can be picked. */
function Strip({ track, steps, current, shown, pick }: { track: Track; steps: Step[]; current: StepId; shown: StepId; pick: Partial<Record<StepId, () => void>> }) {
  const byId = new Map(steps.map((s) => [s.id, s]));
  const stages = STAGES[track].map((st) => ({ ...st, steps: st.ids.map((id) => byId.get(id)).filter((x): x is Step => !!x) }));
  return (
    <ol className="flex items-start">
      {stages.map((st, i) => {
        const done = st.steps.every((s) => s.done);
        const now = st.steps.some((s) => s.id === current);
        return (
          <li key={st.label} aria-current={now ? 'step' : undefined} className="relative flex min-w-0 flex-1 flex-col items-center gap-1.5 text-center">
            {i > 0 && <span aria-hidden className={cn('absolute right-1/2 top-3.5 h-0.5 w-full -translate-y-1/2', stages[i - 1].steps.every((s) => s.done) ? 'bg-ink' : 'bg-surface-pressed')} />}
            <span className={cn(
              'relative z-10 flex size-7 items-center justify-center rounded-full text-xs font-semibold tabular-nums',
              done ? 'bg-ink text-on-ink' : now ? 'bg-surface text-ink ring-2 ring-ink ring-inset' : 'bg-surface-soft text-mute',
            )}>
              {done ? <Check className="size-3.5" strokeWidth={3} /> : i + 1}
            </span>
            <span className={cn('text-sm', now ? 'font-semibold text-ink' : done ? 'text-body' : 'text-mute')}>{st.label}</span>
            <span className="flex flex-wrap justify-center gap-x-1.5 px-1 text-xs leading-5">
              {st.steps.map((s, j) => {
                const label = (
                  <span className={cn(
                    'inline-flex items-center gap-0.5',
                    s.id === current ? 'font-semibold text-ink' : s.done ? 'text-body' : 'text-mute',
                    s.id === shown && s.id !== current && 'underline underline-offset-2',
                  )}>
                    {s.done && <Check className="size-3" strokeWidth={3} />}
                    {s.label}
                  </span>
                );
                return (
                  <span key={s.id} className="inline-flex items-center gap-x-1.5">
                    {j > 0 && <span aria-hidden className="text-mute">·</span>}
                    {pick[s.id] ? <button type="button" onClick={pick[s.id]} className="rounded outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ink">{label}</button> : label}
                  </span>
                );
              })}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/**
 * The guide card: Upgrade / New switch (`chooser`), the step strip and the shown step's action. `actions` render steps
 * in place; other steps get a link to their page. Hidden, it keeps only what this page needs to go on.
 */
export function GuidePanel({ chooser, actions = {} }: { chooser?: boolean; actions?: Partial<Record<StepId, ReactNode>> }) {
  const g = useGuide();
  const [location, navigate] = useLocation();
  const [picked, setPicked] = useState<StepId>();
  if (!g || !g.current) return null;
  const current = g.current;
  const step = g.steps.find((s) => s.id === picked && actions[s.id]) ?? current;
  // No Go when the step's control is on this page (it carries the hint).
  const action = actions[step.id] ?? (step.go && step.go !== location && !(step === current && current.target) && (
    <Button variant="secondary" className="self-start" onClick={() => navigate(step.go!)}>Continue<ArrowRight /></Button>
  ));
  const toggle = (
    <button type="button" className="text-xs font-semibold text-mute hover:text-ink" onClick={() => g.setHidden(!g.hidden)}>
      {g.hidden ? 'Show steps' : 'Hide steps'}
    </button>
  );
  // Hidden steps keep the way on (an action here, or Continue to the step's page), so the upgrade stays reachable from Home.
  if (g.hidden && !chooser && !action) return <div className="flex justify-end">{toggle}</div>;
  return (
    <Card
      className="@container/strip gap-6"
      title={chooser ? undefined : 'Upgrade to PQAI'}
      aside={
        <>
          {chooser && (
            <Segmented className="ml-auto" value={g.track} onChange={(t) => { g.setTrack(t); setPicked(undefined); }} items={[{ value: 'migrate', label: 'Use existing Safe' }, { value: 'create', label: 'Create new Safe' }]} />
          )}
          {!chooser && toggle}
        </>
      }
    >
      {chooser && (
        <div className="flex items-start justify-between gap-4">
          <p className="text-sm text-body">
            {g.track === 'migrate'
              ? 'Your existing Safe upgrades to PQAI in place, keeping its address and assets; its owners become leanSPHINCS keys.'
              : 'Your new PQAI Safe is owned by leanSPHINCS keys, not ECDSA keys.'}
          </p>
          <span className="shrink-0">{toggle}</span>
        </div>
      )}
      {!g.hidden && <Strip track={g.track} steps={g.steps} current={current.id} shown={step.id} pick={Object.fromEntries(Object.keys(actions).map((id) => [id, () => setPicked(id as StepId)]))} />}
      {action && (
        <div className={cn('flex min-w-0 flex-col gap-3', !g.hidden && 'border-t border-border pt-6')}>
          <p className="text-sm font-semibold">{step.hint}</p>
          {action}
        </div>
      )}
    </Card>
  );
}
