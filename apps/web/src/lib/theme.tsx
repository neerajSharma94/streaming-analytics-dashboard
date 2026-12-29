import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';

export type ThemeSetting = 'system' | 'light' | 'dark';
type Resolved = 'light' | 'dark';

const ThemeContext = createContext<{ setting: ThemeSetting; resolved: Resolved; setSetting: (t: ThemeSetting) => void }>({
  setting: 'system',
  resolved: 'light',
  setSetting: () => undefined,
});

function systemTheme(): Resolved {
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [setting, setSettingState] = useState<ThemeSetting>(() => {
    const t = typeof localStorage !== 'undefined' ? localStorage.getItem('dl-theme') : null;
    return t === 'light' || t === 'dark' ? t : 'system';
  });
  const [system, setSystem] = useState<Resolved>(systemTheme);

  useEffect(() => {
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
    const onChange = () => setSystem(systemTheme());
    mq?.addEventListener('change', onChange);
    return () => mq?.removeEventListener('change', onChange);
  }, []);

  const resolved = setting === 'system' ? system : setting;
  useEffect(() => {
    // data-theme is always stamped with the resolved value; CSS keys off it.
    document.documentElement.dataset.theme = resolved;
  }, [resolved]);

  const setSetting = (t: ThemeSetting) => {
    setSettingState(t);
    if (t === 'system') localStorage.removeItem('dl-theme');
    else localStorage.setItem('dl-theme', t);
  };
  return <ThemeContext.Provider value={{ setting, resolved, setSetting }}>{children}</ThemeContext.Provider>;
}

export function useTheme() {
  return useContext(ThemeContext);
}

/** Read a CSS custom property (resolved for the current theme). */
export function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}
