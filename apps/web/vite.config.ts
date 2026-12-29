import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const api = process.env.API_URL ?? 'http://localhost:8401';

// `--mode demo` builds the static GitHub Pages demo (VITE_DEMO=1 from .env.demo):
// served under the repository path, with an in-browser backend instead of /api.
export default defineConfig(({ mode }) => {
  const demo = mode === 'demo';
  return {
    plugins: [react()],
    base: demo ? '/streaming-analytics-dashboard/' : '/',
    server: {
      port: 3400,
      strictPort: true,
      proxy: { '/api': { target: api, changeOrigin: false } },
    },
    preview: demo
      ? { port: 3401, strictPort: true }
      : {
          port: 3400,
          strictPort: true,
          proxy: { '/api': { target: api, changeOrigin: false } },
        },
    build: {
      target: 'es2022',
      sourcemap: !demo,
      outDir: demo ? 'dist-demo' : 'dist',
      rollupOptions: {
        output: {
          manualChunks: (id: string) => {
            if (id.includes('node_modules/uplot')) return 'uplot';
            if (id.includes('node_modules/react') || id.includes('node_modules/scheduler')) return 'react';
            return undefined;
          },
        },
      },
    },
  };
});
