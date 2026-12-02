import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Seam Code's own dev port, so it runs beside Seam's dev server on 1420.
export default defineConfig({
    build: { emptyOutDir: true, outDir: 'dist', target: 'safari18' },
    clearScreen: false,
    plugins: [react(), tailwindcss()],
    publicDir: '../../public',
    root: import.meta.dirname,
    server: {
        fs: { allow: ['../..'] },
        port: 1421,
        strictPort: true,
        watch: { ignored: ['**/src-tauri/**'] },
    },
    worker: { format: 'es' },
});
