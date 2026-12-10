"use client";

import { useEffect } from "react";
import { SessionProvider } from "next-auth/react";
import { ThemeProvider } from "@/context/ThemeContext";
import { initClientTelemetry } from "@/utils/clientLogger";

export function Providers({ children }: { children: React.ReactNode }) {
  useEffect(() => {
    initClientTelemetry();
  }, []);

  return (
    <SessionProvider>
      <ThemeProvider>
        {children}
      </ThemeProvider>
    </SessionProvider>
  );
}
