import type { Metadata, Viewport } from "next";
import { DM_Sans, Outfit } from "next/font/google";
import { GlassScene } from "@/components/GlassScene";
import "./globals.css";

const outfit = Outfit({
  subsets: ["latin"],
  weight: ["600", "700", "800"],
  variable: "--font-heading",
});
const dmSans = DM_Sans({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  variable: "--font-body",
});

export const metadata: Metadata = {
  title: {
    default: "Vittare Dashboard",
    template: "%s · Vittare",
  },
  description: "Vendas, margem e estoque da conta seller",
};
export const viewport: Viewport = {
  width: "device-width", initialScale: 1,
  themeColor: [{ media: "(prefers-color-scheme: light)", color: "#f0ebe3" }, { media: "(prefers-color-scheme: dark)", color: "#100d0a" }],
};

// Sem escolha salva, o painel abre no vidro escuro. Tema salvo continua valendo.
const themeInit = `try{var t=localStorage.getItem("theme");if(t==="light")document.documentElement.setAttribute("data-theme","light");else if(t==="system"){}else document.documentElement.setAttribute("data-theme","dark")}catch(e){document.documentElement.setAttribute("data-theme","dark")}`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="pt-BR" className={`${outfit.variable} ${dmSans.variable}`} suppressHydrationWarning>
      <head><script dangerouslySetInnerHTML={{ __html: themeInit }} /></head>
      <body className="min-h-dvh antialiased">
        <GlassScene />
        {children}
      </body>
    </html>
  );
}
