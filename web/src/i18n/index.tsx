import { createContext, use, useCallback, useEffect, useState, type ReactNode } from "react";
import { en } from "./en.ts";
import { ja, type Key } from "./ja.ts";

export type { Key } from "./ja.ts";
type Lang = "ja" | "en";
const words = { ja, en };
const STORE = "fumibako.lang";

export const translate = (lang: Lang, key: Key, vars: Record<string, string | number> = {}): string => words[lang][key].replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? ""));

const Context = createContext<{ lang: Lang; setLang: (l: Lang) => void }>({ lang: "ja", setLang: () => {} });
export function LanguageProvider({ children }: { children: ReactNode }) {
  const [lang, set] = useState<Lang>(() => (localStorage.getItem(STORE) as Lang | null) ?? (navigator.language.startsWith("ja") ? "ja" : "en"));
  useEffect(() => { document.documentElement.lang = lang; }, [lang]);
  return <Context value={{ lang, setLang: (l) => { localStorage.setItem(STORE, l); set(l); } }}>{children}</Context>;
}

export function useT() {
  const { lang, setLang } = use(Context);
  const t = useCallback((key: Key, vars?: Record<string, string | number>) => translate(lang, key, vars), [lang]);
  const has = useCallback((key: string): key is Key => Object.hasOwn(ja, key), []);
  const date = useCallback((ms: number) => new Intl.DateTimeFormat(lang, { dateStyle: "medium", timeStyle: "short" }).format(ms), [lang]);
  const size = useCallback((n: number) => {
    const units = ["B", "KB", "MB", "GB"];
    let i = 0;
    while (n >= 1024 && i < 3) { n /= 1024; i++; }
    return `${new Intl.NumberFormat(lang, { maximumFractionDigits: i ? 1 : 0 }).format(n)} ${units[i]}`;
  }, [lang]);
  return { t, has, date, size, lang, setLang };
}
