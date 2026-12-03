import type { Config } from "tailwindcss";

// Palette is white / black / grey only. Values live in CSS variables
// (src/styles/index.css) so a dark theme can be added later by overriding them.
// The status colours are the single exception and are used only for health dots.
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        bg: "var(--bg)",
        surface: "var(--surface)",
        line: "var(--border)",
        muted: "var(--muted)",
        text: "var(--text)",
        ink: "var(--ink)",
        status: {
          ok: "#16a34a",
          warn: "#d97706",
          down: "#dc2626",
          off: "#a3a3a3",
        },
      },
      fontFamily: {
        sans: ["Inter", "ui-sans-serif", "system-ui", "-apple-system", "Segoe UI", "Roboto", "sans-serif"],
        mono: ["ui-monospace", "SFMono-Regular", "Menlo", "Consolas", "monospace"],
      },
      borderRadius: { DEFAULT: "6px", lg: "8px" },
    },
  },
  plugins: [],
} satisfies Config;
