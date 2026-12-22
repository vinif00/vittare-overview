import type { ReactNode } from "react";

function Icon({ children }: { children: ReactNode }) {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {children}
    </svg>
  );
}

export const navIcons: Record<string, ReactNode> = {
  overview: (
    <Icon>
      <path d="M4 19V9" /><path d="M10 19V5" /><path d="M16 19v-7" /><path d="M22 19H2" />
    </Icon>
  ),
  products: (
    <Icon>
      <path d="M21 8l-9-5-9 5 9 5 9-5z" /><path d="M3 8v8l9 5 9-5V8" /><path d="M12 13v8" />
    </Icon>
  ),
  ab: (
    <Icon>
      <path d="M8 4v16" /><path d="M16 4v16" /><path d="M4 8h8" /><path d="M12 16h8" />
    </Icon>
  ),
  sales: (
    <Icon>
      <rect x="3" y="5" width="18" height="16" rx="2" /><path d="M3 10h18" /><path d="M8 3v4" /><path d="M16 3v4" />
    </Icon>
  ),
  stock: (
    <Icon>
      <path d="M3 7h18v13H3z" /><path d="M3 7l3-4h12l3 4" /><path d="M12 11v5" />
    </Icon>
  ),
  orders: (
    <Icon>
      <path d="M7 4h10l2 4H5l2-4z" /><path d="M5 8v12h14V8" /><path d="M9 12h6" />
    </Icon>
  ),
  ads: (
    <Icon>
      <path d="M4 10v4h3l6 4V6L7 10H4z" /><path d="M16 9.5a4 4 0 0 1 0 5" />
    </Icon>
  ),
  settings: (
    <Icon>
      <circle cx="12" cy="12" r="3" /><path d="M12 3v2M12 19v2M4.9 6.5l1.4 1.4M17.7 16.1l1.4 1.4M3 12h2M19 12h2M4.9 17.5l1.4-1.4M17.7 7.9l1.4-1.4" />
    </Icon>
  ),
  channel: (
    <Icon>
      <path d="M5 12h14" /><path d="M13 6l6 6-6 6" />
    </Icon>
  ),
  back: (
    <Icon>
      <path d="M19 12H5" /><path d="M11 6l-6 6 6 6" />
    </Icon>
  ),
  listings: (
    <Icon>
      <path d="M4 6h16" /><path d="M4 12h16" /><path d="M4 18h10" />
    </Icon>
  ),
  conversion: (
    <Icon>
      <path d="M4 12a8 8 0 0 1 13.5-5.8L20 8" /><path d="M20 4v4h-4" /><path d="M20 12a8 8 0 0 1-13.5 5.8L4 16" /><path d="M4 20v-4h4" />
    </Icon>
  ),
};
