import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  root: '.',
  build: {
    outDir: 'dist/renderer',
    emptyOutDir: true,
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks: (id) => {
          if (id.includes('node_modules/react-force-graph-2d/') ||
              id.includes('node_modules/force-graph/') ||
              id.includes('node_modules/d3-') ||
              id.includes('node_modules/lodash-es/') ||
              id.includes('node_modules/@tweenjs/') ||
              id.includes('node_modules/kapsule/') ||
              id.includes('node_modules/react-kapsule/') ||
              id.includes('node_modules/accessor-fn/') ||
              id.includes('node_modules/bezier-js/') ||
              id.includes('node_modules/canvas-color-tracker/')) {
            return 'vendor-graph';
          }
          if (id.includes('node_modules/react-markdown/') ||
              id.includes('node_modules/remark') ||
              id.includes('node_modules/unified/') ||
              id.includes('node_modules/micromark') ||
              id.includes('node_modules/mdast') ||
              id.includes('node_modules/hast') ||
              id.includes('node_modules/vfile/') ||
              id.includes('node_modules/unist')) {
            return 'vendor-markdown';
          }
          if (id.includes('node_modules/framer-motion/') ||
              id.includes('node_modules/@radix-ui/') ||
              id.includes('node_modules/cmdk/') ||
              id.includes('node_modules/lucide-react/') ||
              id.includes('node_modules/class-variance-authority/') ||
              id.includes('node_modules/clsx/') ||
              id.includes('node_modules/tailwind-merge/')) {
            return 'vendor-ui';
          }
          if (id.includes('node_modules/react/') ||
              id.includes('node_modules/react-dom/') ||
              id.includes('node_modules/react-router-dom/') ||
              id.includes('node_modules/scheduler/')) {
            return 'vendor-react';
          }
        },
      },
    },
  },
  resolve: {
    alias: {
      '@': import.meta.dirname + '/src/renderer',
      '@shared': import.meta.dirname + '/src/shared',
    },
  },
  server: {
    port: 3000,
    proxy: {
      '/api': 'http://localhost:3001',
      '/health': 'http://localhost:3001',
    },
  },
});
