import { defineConfig } from 'vite';

export default defineConfig({
  server: { proxy: { '/api/v1': 'http://127.0.0.1:8765' } },
  build: {
    outDir: '../kkudrok_GUI-build/dist',
    emptyOutDir: true,
    rollupOptions: { input: { dashboard: 'index.html', investigation: 'cfg-investigation.html' } },
  },
});
