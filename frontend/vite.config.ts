/// <reference types="vitest/config" />
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

/** Service Worker mit Build-Kennung erzeugen: jede neue Version bekommt einen eigenen Cache. */
function serviceWorker(enabled: boolean): Plugin {
  const buildId = new Date().toISOString().replace(/\D/g, '').slice(0, 14);
  return {
    name: 'messenger-service-worker',
    apply: 'build',
    generateBundle() {
      if (!enabled) return;
      const source = readFileSync(fileURLToPath(new URL('./src/sw.js', import.meta.url)), 'utf8');
      this.emitFile({ type: 'asset', fileName: 'sw.js', source: source.replaceAll('__BUILD_ID__', buildId) });
    },
  };
}

/** In der Demo gibt es kein installierbares App-Manifest und keinen Service Worker. */
function demoHtml(isDemo: boolean): Plugin {
  return {
    name: 'messenger-demo-html',
    transformIndexHtml(html) {
      if (!isDemo) return html;
      return html
        .replace(/\s*<link rel="manifest"[^>]*>/, '')
        .replace('<title>Matrix Messenger</title>', '<title>Matrix Messenger – Demo</title>')
        .replace(
          /<meta name="description" content="[^"]*">/,
          '<meta name="description" content="Interaktive Demo des Matrix Messengers – läuft vollständig im Browser mit erfundenen Daten.">',
        );
    },
  };
}

export default defineConfig(({ mode }) => {
  const isDemo = mode === 'demo';
  return {
    base: isDemo ? '/demo/' : '/',
    plugins: [react(), serviceWorker(!isDemo), demoHtml(isDemo)],
    build: {
      outDir: isDemo ? 'dist-demo' : 'dist',
      target: 'es2022',
      sourcemap: false,
      chunkSizeWarningLimit: 900,
    },
    // Die Krypto-Bibliothek lädt ihre .wasm-Datei relativ zu sich selbst: nicht vorab bündeln
    optimizeDeps: { exclude: ['@matrix-org/matrix-sdk-crypto-wasm'] },
    server: {
      port: 5173,
      proxy: isDemo
        ? undefined
        : {
            '/_matrix': process.env.SYNAPSE_URL ?? 'http://localhost:8008',
            '/api': process.env.BACKEND_URL ?? 'http://localhost:5000',
          },
    },
    test: {
      include: ['src/**/*.test.ts'],
      environment: 'node',
    },
  };
});
