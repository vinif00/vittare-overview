"use client";
import { useEffect, useRef, useState } from "react";
import { useFormStatus } from "react-dom";

/**
 * Botão de submit para formulários com server action:
 * - cursor pointer + hover/active
 * - enquanto a action roda: desabilita e mostra spinner + texto "pendingText"
 * - ao terminar: mostra "✓ doneText" por 2,5 s
 */
export function SubmitButton({ children, pendingText = "Enviando…", doneText = "feito", className = "", disabled, title }: {
  children: React.ReactNode; pendingText?: string; doneText?: string; className?: string; disabled?: boolean; title?: string;
}) {
  const { pending } = useFormStatus();
  const wasPending = useRef(false);
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (wasPending.current && !pending) { setDone(true); const t = setTimeout(() => setDone(false), 2500); return () => clearTimeout(t); }
    wasPending.current = pending;
  }, [pending]);
  return (
    <button type="submit" disabled={disabled || pending} title={title} aria-busy={pending}
      className={`inline-flex items-center gap-1.5 transition active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-50 ${className}`}>
      {pending ? (
        <><span className="h-3 w-3 animate-spin rounded-full border-2 border-current border-t-transparent" aria-hidden />{pendingText}</>
      ) : done ? (
        <span className="text-pos">✓ {doneText}</span>
      ) : children}
    </button>
  );
}
