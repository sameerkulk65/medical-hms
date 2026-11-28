import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// In development the browser talks to Vite (port 5173) and Vite forwards /api to
// the backend (port 5000). The browser therefore sees one origin: no CORS
// round-trips and the refresh-token cookie is first-party.
// Override the target with BACKEND_URL if the API runs somewhere else.
const backend = process.env.BACKEND_URL || 'http://127.0.0.1:5000'

export default defineConfig({
  plugins: [react()],
  server: {
    host: true, // reachable as localhost and 127.0.0.1
    port: 5173,
    strictPort: true, // fail loudly instead of silently moving to another port
    proxy: {
      '/api': { target: backend, changeOrigin: false },
    },
  },
  preview: {
    host: true,
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': { target: backend, changeOrigin: false },
    },
  },
})
