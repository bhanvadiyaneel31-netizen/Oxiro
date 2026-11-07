/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { ServerResponse } from 'node:http';

// Track content hashes for critical configuration files to prevent spurious
// Vite restarts and tsconfig full-reloads caused by macOS metadata/ctime updates.
const configContentHashes = new Map<string, string>();

function getFileContentHash(filePath: string): string | null {
  try {
    return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
  } catch {
    return null;
  }
}

function isConfigFile(normPath: string): boolean {
  return (
    normPath.endsWith('/vite.config.ts') ||
    normPath.endsWith('/tsconfig.json') ||
    normPath.endsWith('/tsconfig.app.json') ||
    normPath.endsWith('/tsconfig.node.json') ||
    normPath.endsWith('/package.json')
  );
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  resolve: {
    preserveSymlinks: true,
  },
  optimizeDeps: {
    include: ['react', 'react-dom', 'react-dom/client'],
  },
  server: {
    port: 3000,
    watch: {
      ignored: [
        '**/.git/**',
        '**/dist/**',
        '**/.tmp/**',
        '**/tmp/**',
        '**/coverage/**',
        '**/node_modules/**',
        '**/node_modules.nosync/**',
        '**/node_modules 2/**',
        '**/*.tsbuildinfo',
        (filePath: string) => {
          const norm = filePath.replace(/\\/g, '/');

          // Always ignore build outputs, dependencies, VCS, and temporary files
          if (
            norm.includes('/node_modules/') ||
            norm.includes('/node_modules.nosync/') ||
            norm.includes('/node_modules 2/') ||
            norm.includes('/.git/') ||
            norm.includes('/dist/') ||
            norm.includes('/.tmp/') ||
            norm.includes('/coverage/') ||
            norm.endsWith('.tsbuildinfo') ||
            norm.includes('.vite-temp') ||
            /vite\.config\.ts\.timestamp-.*\.mjs$/.test(norm)
          ) {
            return true;
          }

          // Check if this is a configuration file subject to macOS metadata touches
          if (isConfigFile(norm)) {
            const resolved = path.resolve(filePath);
            const currentHash = getFileContentHash(resolved);
            if (!currentHash) {
              return false;
            }

            const previousHash = configContentHashes.get(resolved);
            if (!previousHash) {
              // First time seeing this file, record hash
              configContentHashes.set(resolved, currentHash);
              return false;
            }

            if (currentHash === previousHash) {
              // Content is completely unchanged; ignore spurious metadata/ctime event
              return true;
            }

            // Real content change detected; update hash on next tick to allow Chokidar
            // to dispatch the legitimate change/reload event to Vite
            setTimeout(() => {
              configContentHashes.set(resolved, currentHash);
            }, 300);
            return false;
          }

          return false;
        },
      ],
    },
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:5001',
        changeOrigin: true,
        configure: (proxy) => {
          proxy.on('proxyRes', (proxyRes, _req, res) => {
            if (proxyRes.headers['content-type']?.includes('text/event-stream')) {
              res.setHeader('Cache-Control', 'no-cache');
              res.setHeader('Content-Type', 'text/event-stream');
              res.setHeader('Connection', 'keep-alive');
              res.flushHeaders?.();
            }
          });
          proxy.on('error', (_err, _req, res) => {
            const httpRes = res as ServerResponse | undefined;
            if (httpRes && typeof httpRes.writeHead === 'function' && !httpRes.headersSent) {
              httpRes.writeHead(503, {
                'Content-Type': 'application/json',
                'Retry-After': '2',
              });
              httpRes.end(
                JSON.stringify({
                  error: 'Backend service unavailable',
                  code: 'BACKEND_UNAVAILABLE',
                  message:
                    'The Oxiro backend server is starting up or temporarily unavailable. Please retry in a moment.',
                })
              );
            }
          });
        },
      },
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test/setup.ts'],
    exclude: ['**/node_modules/**', '**/node_modules.nosync/**', '**/dist/**'],
  },
});
