import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: {
    default: "Vittare Dashboard",
    template: "%s · Vittare",
  },
  description: "Vendas, margem e estoque da conta seller",
};
export const viewport: Viewport = {
  width: "device-width", initialScale: 1,
  themeColor: [{ media: "(prefers-color-scheme: light)", color: "#f2f4f6" }, { media: "(prefers-color-scheme: dark)", color: "#0f1418" }],
};

// Aplica o tema salvo antes do primeiro paint (evita flash claro→escuro)
const themeInit = `try{var t=localStorage.getItem("theme");if(t==="dark"||t==="light")document.documentElement.setAttribute("data-theme",t)}catch(e){}`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="pt-BR" suppressHydrationWarning>
      <head><script dangerouslySetInnerHTML={{ __html: themeInit }} /></head>
      <body className="min-h-dvh antialiased">{children}</body>
    </html>
  );
}
