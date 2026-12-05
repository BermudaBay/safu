import { Wallet } from 'lucide-react';
import { useContext, useState } from 'react';
import { isMobileDevice, walletAppLinks } from '../lib/mobile.ts';
import { useApp } from '../lib/state.tsx';
import { cn } from '../lib/utils.ts';
import { Hint, useGuide } from './guide.tsx';
import { AddressText, Blockie, Button, buttonVariants, Sheet, ShellCtx, useCopyAddress } from './kit.tsx';

/** The connected wallet, or Connect wallet (with a picker when several wallets announce themselves). */
export function WalletButton({ size = 'sm', primary }: { size?: 'sm' | 'default'; primary?: boolean }) {
  const app = useApp();
  const [pick, setPick] = useState(false);
  const [busy, setBusy] = useState(false);
  const guide = useGuide();
  // One primary action at a time: while the guide card shows the key step, the header button stays secondary.
  const quiet = !primary && !!guide && !guide.hidden && guide.current?.id === 'key';
  const addr = app.wallet.address;
  const side = useContext(ShellCtx) === 'compact' ? 'top-end' : 'bottom-end';
  const { className: copyCls, ...copy } = useCopyAddress(addr ?? '');
  if (addr) {
    return (
      <Hint at="wallet" side={side}>
        <span {...copy} className={cn('flex min-w-0 items-center gap-2 whitespace-nowrap rounded-full bg-surface-soft py-1.5 pl-2 pr-3 hover:bg-surface-pressed', copyCls)} title={`${addr} (click to copy)`}>
          <Blockie address={addr} size={20} />
          <AddressText address={addr} named={false} copy={false} lead={6} tail={4} truncate />
        </span>
      </Hint>
    );
  }
  if (!app.platform.wallet() && app.platform.webAppUrl) {
    return (
      <Hint at="wallet" side={side}>
        <a href={app.platform.webAppUrl} target="_blank" rel="noreferrer" className={buttonVariants({ size, variant: 'secondary' })}>Continue in web app</a>
      </Hint>
    );
  }
  // A phone browser has no wallet of its own: Connect wallet offers to reopen safu in a wallet app's browser.
  if (!app.platform.wallet() && app.platform.kind !== 'extension' && window.top === window.self && isMobileDevice(navigator)) {
    return (
      <>
        <Hint at="wallet" side={side}>
          <Button size={size} variant={quiet ? 'secondary' : 'primary'} onClick={() => setPick(true)}><Wallet />Connect wallet</Button>
        </Hint>
        {pick && (
          <Sheet title="Connect wallet" onClose={() => setPick(false)}>
            <p className="text-sm text-body">This browser has no wallet. Open safu in your wallet app:</p>
            <div className="flex flex-col gap-1">
              {walletAppLinks(location, navigator).map((l) => (
                <a key={l.name} href={l.href} rel="noreferrer" className="flex items-center gap-3 rounded-md px-3 py-2.5 text-sm font-semibold hover:bg-surface-soft">
                  <Wallet className="size-5" />{l.name}
                </a>
              ))}
            </div>
          </Sheet>
        )}
      </>
    );
  }
  const connect = async () => {
    setBusy(true);
    try {
      await app.connectWallet();
    } catch (e) {
      app.fail(e);
    } finally {
      setBusy(false);
    }
  };
  const options = app.platform.wallets?.() ?? [];
  return (
    <>
      <Hint at="wallet" side={side}>
        <Button size={size} variant={quiet ? 'secondary' : 'primary'} busy={busy} onClick={() => (options.length > 1 ? setPick(true) : connect())}><Wallet />Connect wallet</Button>
      </Hint>
      {pick && (
        <Sheet title="Connect wallet" onClose={() => setPick(false)}>
          <div className="flex flex-col gap-1">
            {options.map((o) => (
              <button
                key={o.id}
                type="button"
                className="flex items-center gap-3 rounded-md px-3 py-2.5 text-left text-sm font-semibold hover:bg-surface-soft"
                onClick={() => {
                  app.platform.chooseWallet?.(o.id);
                  setPick(false);
                  void connect();
                }}
              >
                {o.icon ? <img src={o.icon} alt="" className="size-6 rounded" /> : <Wallet className="size-5" />}
                {o.name}
              </button>
            ))}
          </div>
        </Sheet>
      )}
    </>
  );
}
