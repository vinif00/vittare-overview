"use client";

import { Suspense, useEffect, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { PageSkeleton } from "./PageSkeleton";

function routeKey(pathname: string, search: string) {
  return search ? `${pathname}?${search}` : pathname;
}

function isInternalNav(anchor: HTMLAnchorElement, event: MouseEvent) {
  if (event.defaultPrevented || event.button !== 0) return false;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return false;
  if (anchor.target && anchor.target !== "_self") return false;
  if (anchor.hasAttribute("download")) return false;
  const href = anchor.getAttribute("href");
  if (!href || href.startsWith("#") || href.startsWith("mailto:") || href.startsWith("tel:")) return false;
  const url = new URL(anchor.href, window.location.href);
  if (url.origin !== window.location.origin) return false;
  return routeKey(url.pathname, url.searchParams.toString()) !== routeKey(window.location.pathname, window.location.search.replace(/^\?/, ""));
}

function Shell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const key = routeKey(pathname, searchParams.toString());
  const [from, setFrom] = useState<string | null>(null);
  const pending = from === key;

  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      const anchor = (event.target as HTMLElement | null)?.closest("a");
      if (!(anchor instanceof HTMLAnchorElement)) return;
      if (!isInternalNav(anchor, event)) return;
      setFrom(routeKey(window.location.pathname, window.location.search.replace(/^\?/, "")));
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, []);

  useEffect(() => {
    if (!pending) return;
    const timer = window.setTimeout(() => setFrom(null), 15000);
    return () => window.clearTimeout(timer);
  }, [pending]);

  useEffect(() => {
    document.documentElement.toggleAttribute("data-nav-pending", pending);
    return () => document.documentElement.removeAttribute("data-nav-pending");
  }, [pending]);

  if (!pending) return children;
  return (
    <>
      <div className="fixed top-0 inset-x-0 z-20 h-0.5 overflow-hidden bg-line" aria-hidden>
        <div className="h-full w-1/3 bg-accent animate-pulse" />
      </div>
      <PageSkeleton />
    </>
  );
}

/** Troca o conteúdo pelo esqueleto no clique, antes do servidor responder. */
export function NavigationShell({ children }: { children: React.ReactNode }) {
  return (
    <Suspense fallback={children}>
      <Shell>{children}</Shell>
    </Suspense>
  );
}
