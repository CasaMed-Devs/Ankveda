import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vite';

/**
 * Dev server proxies /api to a backend so the dashboard runs same-origin, like on Firebase Hosting:
 *   ADMIN_API_PROXY=http://127.0.0.1:5001/ankveda-e6471/asia-south2/api   (Functions emulator)
 *   ADMIN_API_PROXY=http://127.0.0.1:8787/api                              (local Express)
 *   default: the staging API on Vercel.
 */
const target = new URL(process.env.ADMIN_API_PROXY ?? 'https://ankveda-backend.vercel.app/api');

/**
 * One spelling of every path. On Windows the shell's working directory can be "d:\…" while packages resolve
 * to "D:\…"; the bundler then treats one file as two modules, so a library is bundled twice with two React
 * contexts ("No QueryClient set", "useLocation() may be used only in the context of a <Router>", two Reacts).
 * realpathSync.native gives the true-case path, and the working directory is moved onto it, so the build is
 * the same whichever casing it was started from (Firebase predeploy, PowerShell, Git Bash).
 */
const root = realpathSync.native(fileURLToPath(new URL('.', import.meta.url)));
process.chdir(root);

export default defineConfig({
  root,
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { '@': join(root, 'src') },
    // Belt and braces: there must only ever be one React — and one React Router (a second copy has its own
    // context → "useLocation() may be used only in the context of a <Router>").
    dedupe: ['react', 'react-dom', 'react-router'],
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: target.origin,
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api/, target.pathname.replace(/\/$/, '')),
      },
    },
  },
  build: { outDir: 'dist', sourcemap: false, chunkSizeWarningLimit: 900 },
});
