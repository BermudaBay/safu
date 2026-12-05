import { useCallback, useEffect, useState } from 'react';

export type ThemePref = 'system' | 'light' | 'dark';
export type Theme = 'light' | 'dark';

const KEY = 'safu:theme:v1';
const DARK = '(prefers-color-scheme: dark)';

const systemDark = () => typeof matchMedia === 'function' && matchMedia(DARK).matches;

function readPref(): ThemePref {
  try {
    const p = localStorage.getItem(KEY);
    return p === 'light' || p === 'dark' || p === 'system' ? p : 'light';
  } catch {
    return 'light';
  }
}

function apply(pref: ThemePref): Theme {
  const theme = pref === 'system' ? (systemDark() ? 'dark' : 'light') : pref;
  document.documentElement.setAttribute('data-theme', theme);
  return theme;
}

export function useTheme() {
  const [pref, setPref] = useState<ThemePref>(readPref);
  const [theme, setTheme] = useState<Theme>(() => apply(readPref()));
  useEffect(() => {
    if (pref !== 'system' || typeof matchMedia !== 'function') return;
    const list = matchMedia(DARK);
    const on = () => setTheme(apply('system'));
    list.addEventListener('change', on);
    return () => list.removeEventListener('change', on);
  }, [pref]);
  const toggle = useCallback(() => {
    const wanted: Theme = theme === 'dark' ? 'light' : 'dark';
    const next: ThemePref = wanted === (systemDark() ? 'dark' : 'light') ? 'system' : wanted;
    try {
      localStorage.setItem(KEY, next);
    } catch {}
    setPref(next);
    setTheme(apply(next));
  }, [theme]);
  return { pref, theme, toggle };
}
