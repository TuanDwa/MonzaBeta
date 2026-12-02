import { defineConfig } from 'vite';

/**
 * Dedicated Vite configuration for "F1 Racing Game".
 * Uses isolated port 5177 (and preview port 4177) to avoid conflicts with any other workspace games.
 */
export default defineConfig({
  server: {
    port: 5177,
    strictPort: false,
  },
  preview: {
    port: 4177,
    strictPort: false,
  },
  build: {
    outDir: 'dist',
    chunkSizeWarningLimit: 850,
  },
});
