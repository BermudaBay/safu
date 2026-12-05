// Phones: a phone browser has no injected wallet (wallet apps inject only into their own browser), so safu offers
// links that reopen this page inside a wallet app's browser, where the wallet is injected and every flow works as on
// desktop. No WalletConnect: no project id, no extra dependency. (As in private-safe-demo's mobileWallet.ts.)

export type WalletLink = { readonly name: string; readonly href: string };

type NavigatorLike = { userAgent?: string; platform?: string; maxTouchPoints?: number };

/** A phone or tablet, iPads included (iPadOS Safari reports a Mac with a touch screen). */
export function isMobileDevice(nav: NavigatorLike | undefined): boolean {
  if (!nav) return false;
  if (/Android|iPhone|iPad|iPod/i.test(nav.userAgent ?? '')) return true;
  return nav.platform === 'MacIntel' && (nav.maxTouchPoints ?? 0) > 1;
}

/** Links that open this page in a wallet app's browser, MetaMask first; path and query are kept. Trust Wallet only on
 *  Android (its iOS app has no dapp browser). */
export function walletAppLinks(page: { origin: string; host: string; pathname: string; search: string }, nav: NavigatorLike): WalletLink[] {
  const url = encodeURIComponent(`${page.origin}${page.pathname}${page.search}`);
  const links: WalletLink[] = [
    { name: 'MetaMask', href: `https://metamask.app.link/dapp/${page.host}${page.pathname}${page.search}` },
    { name: 'Coinbase Wallet', href: `https://go.cb-w.com/dapp?cb_url=${url}` },
  ];
  if (/Android/i.test(nav.userAgent ?? '')) links.push({ name: 'Trust Wallet', href: `https://link.trustwallet.com/open_url?coin_id=60&url=${url}` });
  return links;
}
