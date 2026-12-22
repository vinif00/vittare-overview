"use client";
import type { ReactNode } from "react";
import Link from "next/link";
import { useLinkStatus } from "next/link";

function NavLabel({ label }: { label: string }) {
  const { pending } = useLinkStatus();
  return (
    <span data-pending={pending ? "" : undefined} className="inline-flex items-center gap-2">
      {label}
      {pending && <span className="h-1.5 w-1.5 rounded-full bg-ink animate-pulse" aria-hidden />}
    </span>
  );
}

export function NavLink({ href, label, active, icon }: { href: string; label: string; active: boolean; icon?: ReactNode }) {
  return (
    <Link
      href={href}
      className={`flex items-center gap-2.5 px-3 py-3 md:py-2 md:rounded-full text-sm whitespace-nowrap has-[[data-pending]]:text-ink has-[[data-pending]]:font-medium ${
        active ? "text-ink font-medium md:bg-hover border-b-2 md:border-b-0 border-accent" : "text-muted hover:text-ink hover:md:bg-hover"
      }`}
    >
      {icon && <span className="hidden md:inline-flex shrink-0 opacity-80">{icon}</span>}
      <NavLabel label={label} />
    </Link>
  );
}
