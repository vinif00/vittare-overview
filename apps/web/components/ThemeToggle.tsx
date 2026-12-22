"use client";
import { useEffect, useState, type ReactNode } from "react";

type Theme = "light" | "dark" | "system";
const KEY = "theme";

function apply(t: Theme) {
  const root = document.documentElement;
  if (t === "system") root.removeAttribute("data-theme"); else root.setAttribute("data-theme", t);
}

function IconSun() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 3v2M12 19v2M4.2 4.2l1.4 1.4M18.4 18.4l1.4 1.4M3 12h2M19 12h2M4.2 19.8l1.4-1.4M18.4 5.6l1.4-1.4" />
    </svg>
  );
}
function IconMoon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden>
      <path d="M20 14.5A8.5 8.5 0 1 1 9.5 4 7 7 0 0 0 20 14.5z" />
    </svg>
  );
}
function IconAuto() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden>
      <rect x="4" y="5" width="16" height="12" rx="2" />
      <path d="M8 19h8" />
    </svg>
  );
}

export function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>("dark");
  useEffect(() => {
    try {
      const saved = localStorage.getItem(KEY) as Theme | null;
      if (saved === "light" || saved === "dark" || saved === "system") setTheme(saved);
    } catch { /* ignore */ }
  }, []);
  const choose = (t: Theme) => {
    setTheme(t); apply(t);
    try { if (t === "system") localStorage.setItem(KEY, t); else localStorage.setItem(KEY, t); } catch { /* ignore */ }
  };
  const opts: { v: Theme; title: string; icon: ReactNode }[] = [
    { v: "light", title: "Claro", icon: <IconSun /> },
    { v: "system", title: "Sistema", icon: <IconAuto /> },
    { v: "dark", title: "Escuro", icon: <IconMoon /> },
  ];
  return (
    <div role="group" aria-label="Tema" className="inline-flex rounded-full border border-line bg-surface p-0.5 text-xs">
      {opts.map((o) => (
        <button key={o.v} type="button" title={o.title} aria-pressed={theme === o.v} onClick={() => choose(o.v)}
          className={`px-2 py-1 rounded-full ${theme === o.v ? "bg-ink text-bg" : "text-muted hover:text-ink"}`}>{o.icon}</button>
      ))}
    </div>
  );
}
