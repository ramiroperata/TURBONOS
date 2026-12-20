import type { Metadata } from "next";
import {
  DM_Sans,
  IBM_Plex_Mono,
} from "next/font/google";
import "./globals.css";

const ibmPlexMono = IBM_Plex_Mono({
  variable: "--font-plex-mono",
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
});

const dmSans = DM_Sans({
  variable: "--font-dm-sans",
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
});

export const metadata: Metadata = {
  title: "TURBONOS — Mesa de Renta Fija Argentina",
  description:
    "Workstation institucional de renta fija argentina: valuación en vivo, curvas implícitas de mercado, sintéticos DL + ROFEX, estrategias cross-curva y calculadora de ejecución.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="es-AR"
      data-theme="obsidian"
      data-layout="rail"
      suppressHydrationWarning
      className={`${ibmPlexMono.variable} ${dmSans.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col bg-[var(--surface-canvas)] text-[var(--ink-primary)] font-sans selection:bg-[var(--brand-soft)] selection:text-[var(--brand-accent)] transition-colors duration-200">
        {children}
      </body>
    </html>
  );
}
