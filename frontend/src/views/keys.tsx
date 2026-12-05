import { randomSeed, seedToWords, wordsToSeed } from '@safu/sdk';
import { KeyRound, Lock, Puzzle, RotateCw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useApp, useLoad } from '../lib/state.tsx';
import { errMsg } from '../lib/utils.ts';
import type { ExtensionLink } from '../platform.ts';
import { AddressText, Button, Card, Chip, CopyButton, Field, Grid, Input, Loading, Notice, Rows, Segmented, Sheet, Textarea } from '../ui/kit.tsx';
import { Hint } from '../ui/guide.tsx';

function Words({ words }: { words: string }) {
  return (
    <div className="flex flex-col gap-2">
      <Notice tone="warn" title="Write these down">A leanSPHINCS mnemonic, not an ECDSA wallet seed phrase: the only backup of this key. Keep it offline.</Notice>
      <ol className="grid grid-cols-3 gap-1.5 text-sm sm:grid-cols-5">
        {words.split(' ').map((w, i) => (
          <li key={i} className="rounded-md bg-surface-soft px-2 py-1.5"><span className="mr-1.5 text-xs text-mute tabular-nums">{i + 1}</span>{w}</li>
        ))}
      </ol>
    </div>
  );
}

function useRun() {
  const { fail } = useApp();
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  return [busy, run] as const;
}

function Password({ onSave, busy }: { onSave: (pw: string) => void; busy: boolean }) {
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const error = pw && pw.length < 8 ? 'At least 8 characters' : pw2 && pw !== pw2 ? 'Passwords differ' : null;
  return (
    <div className="flex flex-col gap-3">
      <Field label="Password" htmlFor="pw" error={error}><Input id="pw" type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} /></Field>
      <Field label="Repeat password" htmlFor="pw2"><Input id="pw2" type="password" autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} /></Field>
      <Hint at="key-connect"><Button className="w-full" busy={busy} disabled={!pw || !!error || pw !== pw2} onClick={() => onSave(pw)}>Save key</Button></Hint>
    </div>
  );
}

/**
 * A new key's words and which of them the check asks for, kept in memory (never stored) until the key is saved: the words
 * someone wrote down must be the ones saved, even if the form remounts (a resize across the breakpoint, leaving and coming back).
 */
let draft: { words: string; quiz: number[] } | null = null;

function newDraft() {
  const seed = randomSeed();
  const words = seedToWords(seed);
  seed.fill(0);
  const idx = new Set<number>();
  while (idx.size < 3) idx.add(crypto.getRandomValues(new Uint32Array(1))[0] % 25);
  return { words, quiz: [...idx].sort((a, b) => a - b) };
}

function Onboard({ done }: { done: () => void }) {
  const { platform } = useApp();
  const [busy, run] = useRun();
  const [mode, setMode] = useState<'create' | 'restore'>('create');
  const [step, setStep] = useState<'words' | 'check' | 'password'>('words');
  const [{ words: created, quiz }] = useState(() => (draft ??= newDraft()));
  const [restored, setRestored] = useState<string | null>(null);
  const words = mode === 'restore' && restored ? restored : created;
  const [answers, setAnswers] = useState(['', '', '']);
  const [restore, setRestore] = useState('');
  const [error, setError] = useState<string | null>(null);
  const list = words.split(' ');
  const save = (pw: string) => run(async () => {
    await platform.keys!.save(words, pw);
    draft = null;
    done();
  });

  return (
    <div className="flex flex-col gap-4">
      <Segmented value={mode} onChange={(m) => { setMode(m); setStep('words'); setError(null); }} className="self-start"
        items={[{ value: 'create', label: 'Create' }, { value: 'restore', label: 'Restore' }]} />
      {step === 'password' ? <Password onSave={save} busy={busy} /> : mode === 'restore' ? (
        <>
          <Field label="25 words" htmlFor="restore" error={error}><Textarea id="restore" value={restore} onChange={(e) => setRestore(e.target.value)} /></Field>
          <Hint at="key-connect"><Button className="w-full" onClick={() => {
            try {
              wordsToSeed(restore).fill(0);
              setRestored(restore.trim().toLowerCase().split(/\s+/).join(' '));
              setStep('password');
            } catch (e) {
              setError(errMsg(e));
            }
          }}>Next</Button></Hint>
        </>
      ) : step === 'words' ? (
        <>
          <Words words={words} />
          <Hint at="key-connect"><Button className="w-full" onClick={() => setStep('check')}>I wrote them down</Button></Hint>
        </>
      ) : (
        <>
          <p className="text-sm text-body">Enter these words from your backup.</p>
          {quiz.map((i, j) => (
            <Field key={i} label={`Word ${i + 1}`} htmlFor={`w${i}`}>
              <Input id={`w${i}`} autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={answers[j]} onChange={(e) => setAnswers(answers.map((a, k) => (k === j ? e.target.value : a)))} />
            </Field>
          ))}
          {error && <p role="alert" className="text-sm text-danger-ink">{error}</p>}
          <div className="flex justify-between">
            <Button variant="secondary" onClick={() => setStep('words')}>Back</Button>
            <Hint at="key-connect" side="bottom-end"><Button onClick={() => (quiz.every((i, j) => answers[j].trim().toLowerCase() === list[i]) ? setStep('password') : setError('Words do not match'))}>Next</Button></Hint>
          </div>
        </>
      )}
    </div>
  );
}

function Erase({ done, label = 'Erase key' }: { done: () => void; label?: string }) {
  const { platform } = useApp();
  const [busy, run] = useRun();
  const [confirm, setConfirm] = useState('');
  return (
    <details className="text-sm">
      <summary className="text-body">{label}</summary>
      <p className="mt-2 text-body">Only your 25 words restore it.</p>
      <div className="mt-2 flex gap-2">
        <Field label="Type DELETE" htmlFor="erase" className="flex-1"><Input id="erase" value={confirm} onChange={(e) => setConfirm(e.target.value)} /></Field>
        <Button variant="destructive" busy={busy} disabled={confirm !== 'DELETE'} onClick={() => run(async () => { await platform.keys!.erase(); done(); })}>Erase</Button>
      </div>
    </details>
  );
}

function KeyCard() {
  const app = useApp();
  const proven = useLoad(
    // Publishes it here too: the app's own publish may still be in flight.
    async () => {
      const a = app.account;
      return !!a && app.api.key(a.publicKey).then((r) => r.proven || app.api.putKey(a.publicKey, a.proof).then((x) => x.proven)).catch(() => false);
    },
    [app.account?.publicKey, app.backendUrl],
  );
  if (!app.account) return <Loading />;
  const { publicKey, owner } = app.account;
  return (
    <Rows rows={[
      ['Public key', <span className="flex items-start gap-1"><span className="text-address min-w-0">{publicKey}</span><CopyButton value={publicKey} label="Copy public key" /></span>],
      ['Owner', <AddressText address={owner} named={false} className="min-w-0 break-all" />],
      ['KeyProof', proven.data ? <Chip tone="ok">published</Chip> : <Chip>not published</Chip>],
    ]} />
  );
}

function Sites() {
  const { platform } = useApp();
  const sites = useLoad(() => platform.keys!.sites?.() ?? Promise.resolve([]), []);
  const [busy, run] = useRun();
  if (!sites.data?.length) return null;
  return (
    <details className="text-sm">
      <summary className="text-body">Connected sites ({sites.data.length})</summary>
      <div className="mt-2 flex flex-col gap-1.5">
        {sites.data.map((o) => (
          <div key={o} className="flex items-center gap-2">
            <span className="min-w-0 flex-1 break-all">{o}</span>
            <Button variant="secondary" size="sm" busy={busy} onClick={() => run(async () => { await platform.keys!.revokeSite!(o); sites.reload(); })}>Disconnect</Button>
          </div>
        ))}
      </div>
    </details>
  );
}

function Backup() {
  const { platform } = useApp();
  const [busy, run] = useRun();
  const [pw, setPw] = useState('');
  const [words, setWords] = useState<string | null>(null);
  if (words) return <Words words={words} />;
  return (
    <details className="text-sm">
      <summary className="text-body">Back up key</summary>
      <div className="mt-2 flex gap-2">
        <Field label="Password" htmlFor="backup-pw" className="flex-1"><Input id="backup-pw" type="password" value={pw} onChange={(e) => setPw(e.target.value)} /></Field>
        <Button variant="secondary" busy={busy} disabled={!pw} onClick={() => run(async () => setWords(await platform.keys!.backup(pw)))}>Show</Button>
      </div>
    </details>
  );
}

function Vault({ onChange }: { onChange?: () => void }) {
  const app = useApp();
  const keys = app.platform.keys!;
  const st = useLoad(() => keys.state(), []);
  const [busy, run] = useRun();
  const [pw, setPw] = useState('');
  const done = () => {
    st.reload();
    void app.refreshAccount();
    onChange?.();
  };
  if (!st.data) return st.error ? <Notice tone="warn">{errMsg(st.error)}</Notice> : <Loading />;
  if (st.data.status === 'none') return <Grid><Card title="New key"><Onboard done={done} /></Card></Grid>;
  if (st.data.status === 'locked') {
    return (
      <Grid>
        <Card title="Unlock">
          <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); run(async () => { await keys.unlock(pw); setPw(''); done(); }); }}>
            <Field label="Password" htmlFor="unlock"><Input id="unlock" type="password" autoComplete="current-password" autoFocus value={pw} onChange={(e) => setPw(e.target.value)} /></Field>
            <Hint at="key-connect" flow><Button type="submit" className="w-full" busy={busy} disabled={!pw}>Unlock</Button></Hint>
          </form>
          <Erase done={done} />
        </Card>
        {app.account && <Card title="Key"><KeyCard /></Card>}
      </Grid>
    );
  }
  return (
    <Grid>
      <Card title="Key" aside={<Button variant="secondary" size="sm" busy={busy} onClick={() => run(async () => { await keys.lock(); done(); })}><Lock />Lock</Button>}>
        <KeyCard />
      </Card>
      <Card title="Manage">
        <Backup />
        <Sites />
        <Erase done={done} />
      </Card>
    </Grid>
  );
}

/** Browser key: its backup words go into the extension, then the extension signs. */
function Move({ done }: { done: () => void }) {
  const { platform } = useApp();
  const [busy, run] = useRun();
  const [pw, setPw] = useState('');
  const [words, setWords] = useState<string | null>(null);
  return (
    <Card title="Extension found" aside={!words && <Button variant="ghost" size="sm" onClick={done}>Use extension</Button>}>
      {words ? (
        <>
          <Words words={words} />
          <p className="text-sm text-body">Restore them in the extension.</p>
          <Button onClick={done}>Use extension</Button>
        </>
      ) : (
        <div className="flex gap-2">
          <Field label="Password" htmlFor="move-pw" className="flex-1"><Input id="move-pw" type="password" value={pw} onChange={(e) => setPw(e.target.value)} /></Field>
          <Button busy={busy} disabled={!pw} onClick={() => run(async () => setWords(await platform.keys!.backup(pw)))}>Move key</Button>
        </div>
      )}
    </Card>
  );
}

/** Web: the extension when present, else a browser key. */
function WebKeys({ ext, start }: { ext: ExtensionLink; start?: boolean }) {
  const app = useApp();
  const [present, setPresent] = useState(ext.present);
  const [n, setN] = useState(0);
  const [pick, setPick] = useState(!!start && !ext.present() && !ext.url);
  const [opened, setOpened] = useState(false);
  const [busy, run] = useRun();
  const st = useLoad(() => app.platform.keys!.state(), [n]);
  useEffect(() => {
    if (present) return void app.refreshAccount();
    const t = setInterval(() => ext.present() && setPresent(true), 1000);
    return () => clearInterval(t);
  }, [present]);
  const changed = () => {
    setN((x) => x + 1);
    void app.refreshAccount();
  };
  const connect = () => run(async () => void (await app.connectKey()));
  const store = () => {
    window.open(ext.url, '_blank', 'noopener');
    setOpened(true);
  };
  const reload = opened && !present && (
    <Button variant="ghost" size="sm" className="self-start" onClick={() => location.reload()}><RotateCw />Installed? Reload</Button>
  );
  if (!st.data) return st.error ? <Notice tone="warn">{errMsg(st.error)}</Notice> : <Loading />;
  const browserKey = st.data.status !== 'none';

  if (present && ext.active() && !pick) {
    const useBrowser = () => {
      if (!browserKey) return setPick(true);
      ext.use(false);
      changed();
    };
    return (
      <Grid>
        <Card title="Extension">
          {app.account && <KeyCard />}
          {/* Short, same-size faces in one row: the extension's Connect first, the browser key as the alternative. */}
          <div className="flex flex-wrap items-start gap-2">
            {!app.account && <Hint at="key-connect" flow className="items-start"><Button busy={busy} onClick={connect}><Puzzle />Connect</Button></Hint>}
            {(browserKey || (!app.account && isSecureContext)) && (
              <Button variant="secondary" title="Keep the key in this browser instead" onClick={useBrowser}><KeyRound />Browser</Button>
            )}
          </div>
          {browserKey && <Erase label="Erase browser key" done={changed} />}
        </Card>
      </Grid>
    );
  }
  if (!browserKey && !pick) {
    return (
      <Grid>
        <Card>
          <p className="text-sm text-body">Keep your key in</p>
          <div className="flex flex-wrap items-start gap-2">
            {ext.url && <Hint at="key-connect"><Button title="Add the safu extension (safer)" onClick={store}><Puzzle />Extension</Button></Hint>}
            {isSecureContext && (
              <Hint at={ext.url ? undefined : 'key-connect'}>
                <Button variant={ext.url ? 'secondary' : 'primary'} title="Keep the key in this browser" onClick={() => setPick(true)}><KeyRound />Browser</Button>
              </Hint>
            )}
          </div>
          {!ext.url && !isSecureContext && <Notice tone="warn">Open this app over HTTPS.</Notice>}
          {reload}
        </Card>
      </Grid>
    );
  }
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Chip tone="brand"><KeyRound className="size-3.5" />Browser key</Chip>
        {(present || ext.url) && <span className="text-body">The extension is safer.</span>}
        {!present && ext.url && <Button variant="link" size="sm" onClick={store}>Add extension</Button>}
        {!browserKey && <Button variant="link" size="sm" onClick={() => setPick(false)}>Back</Button>}
      </div>
      {reload}
      {present && browserKey && <Move done={() => { ext.use(true); setPick(false); changed(); connect(); }} />}
      <Vault onChange={changed} />
    </div>
  );
}

/** Asks for the browser key's password when it must sign while locked. */
export function UnlockPrompt() {
  const app = useApp();
  const [busy, run] = useRun();
  const [pw, setPw] = useState('');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  return (
    <Sheet title="Unlock key" onClose={() => app.endUnlock(false)}>
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); run(async () => { await app.platform.keys!.unlock(pw); app.endUnlock(true); }); }}>
        <Field label="Password" htmlFor="unlock-prompt"><Input ref={input} id="unlock-prompt" type="password" autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} /></Field>
        <Button type="submit" busy={busy} disabled={!pw}>Unlock</Button>
      </form>
    </Sheet>
  );
}

export function Keys({ start }: { start?: boolean } = {}) {
  const { platform } = useApp();
  return platform.extension ? <WebKeys ext={platform.extension} start={start} /> : <Vault />;
}
