import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// No dev proxy: the browser calls the backend directly and the backend's
// CORS_ORIGINS setting (default http://localhost:5173) allows this origin.
export default defineConfig({
  plugins: [react()],
  server: { port: 5173 },
});
