import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  base: './',
  server: {
    host: '127.0.0.1',
    port: 5173,
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
    // Recharts + d3 legitimately exceeds 500 kB; isolated in its own cached
    // chunk above, so raise the warning threshold to avoid false alarms.
    chunkSizeWarningLimit: 600,
    rollupOptions: {
      output: {
        manualChunks: {
          // Recharts + d3 is the bulk of the bundle; isolate it so the app
          // shell stays small and the chart vendor chunk caches independently.
          charts: ['recharts'],
          react: ['react', 'react-dom'],
        },
      },
    },
  },
})
