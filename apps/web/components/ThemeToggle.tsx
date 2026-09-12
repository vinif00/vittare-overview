"use client";
import { useEffect, useState } from "react";

type Theme = "light" | "dark" | "system";
const KEY = "theme";

function apply(t: Theme) {
  const root = document.documentElement;
  if (t === "system") root.removeAttribute("data-theme"); else root.setAttribute("data-theme", t);
}

export function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>("system");
  useEffect(() => {
    try { const saved = localStorage.getItem(KEY) as Theme | null; if (saved) setTheme(saved); } catch { /* ignore */ }
  }, []);
  const choose = (t: Theme) => {
    setTheme(t); apply(t);
    try { if (t === "system") localStorage.removeItem(KEY); else localStorage.setItem(KEY, t); } catch { /* ignore */ }
  };
  const opts: { v: Theme; label: string; title: string }[] = [
    { v: "light", label: "☀", title: "Claro" }, { v: "system", label: "A", title: "Sistema" }, { v: "dark", label: "☾", title: "Escuro" },
  ];
  return (
    <div role="group" aria-label="Tema" className="inline-flex rounded-md border border-line bg-surface p-0.5 text-xs">
      {opts.map((o) => (
        <button key={o.v} type="button" title={o.title} aria-pressed={theme === o.v} onClick={() => choose(o.v)}
          className={`px-2 py-1 rounded ${theme === o.v ? "bg-ink text-bg" : "text-muted hover:text-ink"}`}>{o.label}</button>
      ))}
    </div>
  );
}
