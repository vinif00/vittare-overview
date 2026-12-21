"use client";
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

export function NavLink({ href, label, active }: { href: string; label: string; active: boolean }) {
  return (
    <Link
      href={href}
      className={`block px-3 py-3 md:py-2 md:rounded-md text-sm whitespace-nowrap has-[[data-pending]]:text-ink has-[[data-pending]]:font-medium ${
        active ? "text-ink font-medium md:bg-bg border-b-2 md:border-b-0 border-ink" : "text-muted hover:text-ink"
      }`}
    >
      <NavLabel label={label} />
    </Link>
  );
}
