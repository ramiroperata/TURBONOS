import type { Metadata } from "next";
import { Plus_Jakarta_Sans, JetBrains_Mono } from "next/font/google";
import "./globals.css";

const plusJakartaSans = Plus_Jakarta_Sans({
  variable: "--font-sans-app",
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
});

const jetBrainsMono = JetBrains_Mono({
  variable: "--font-mono-app",
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
});

export const metadata: Metadata = {
  title: "TURBONOS — Valuación DCF Nominal de Bonos Argentinos en Pesos",
  description:
    "Valuación en vivo por DCF Nominal de bonos argentinos en pesos (LECAP, CER y TAMAR) con precios de mercado Data912 y escenarios editables en 3 capas.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="es-AR"
      className={`${plusJakartaSans.variable} ${jetBrainsMono.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col bg-[#F6F7F9] text-[#0F172A] font-sans selection:bg-[#0F4C81]/15 selection:text-[#0F4C81]">
        {children}
      </body>
    </html>
  );
}
