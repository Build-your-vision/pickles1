import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'path';
import { loadEnv } from 'vite';

// https://vitejs.dev/config/
export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  return {
    plugins: [react()],
    resolve: {
      alias: {
        '@': resolve(__dirname, 'src'),
      },
    },
    server: {
      port: 5173,
      host: '0.0.0.0', // This allows access from any device on the network
      // Disabled proxy to use direct API calls
      // proxy: {
      //   '/api': {
      //     target: env.VITE_API_BASE_URL || env.VITE_API_URL || 'http://localhost:5012',
      //     changeOrigin: true,
      //     secure: false,
      //     rewrite: (path) => path.replace(/^\/api/, '/api'),
      //   },
      // },
    },
    esbuild: { drop: ['console', 'debugger'] },
    build: {
      outDir: 'dist',
      sourcemap: false,
      rollupOptions: {
        output: {
          manualChunks: {
            vendor: ['react', 'react-dom', 'react-router-dom'],
            ui: ['@heroicons/react', 'framer-motion'],
          },
        },
      },
      chunkSizeWarningLimit: 1000,
    },
  };
});