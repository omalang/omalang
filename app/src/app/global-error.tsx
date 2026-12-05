"use client";

import { useEffect } from "react";

/**
 * Last-resort boundary for errors in the root layout itself.
 * It replaces the root layout, so it renders its own document and cannot rely
 * on the app's stylesheet; the inline styles keep it readable in both themes.
 */
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("Global error", error);
  }, [error]);
  return (
    <html lang="en">
      <body
        style={{
          margin: 0,
          minHeight: "100vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: 16,
          fontFamily: "system-ui, sans-serif",
          background: "Canvas",
          color: "CanvasText",
        }}
      >
        <main role="alert" style={{ maxWidth: 440, width: "100%" }}>
          <h1 style={{ fontSize: "1.5rem", margin: "0 0 8px" }}>The app could not start</h1>
          <p style={{ margin: "0 0 16px", lineHeight: 1.5 }}>
            Your saved progress is safe on this device. Try again, or reload the page.
          </p>
          <button
            type="button"
            onClick={reset}
            style={{ minHeight: 44, padding: "0 16px", fontWeight: 700, cursor: "pointer" }}
          >
            Try again
          </button>
        </main>
      </body>
    </html>
  );
}
