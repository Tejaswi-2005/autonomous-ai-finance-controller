import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
      {
        name: 'disable-hmr-websocket-client',
        apply: 'serve',
        configureServer(server) {
          if (server.config.server.hmr !== false) return;
          server.middlewares.use((req, res, next) => {
            if (!req.url?.startsWith('/@vite/client')) return next();
            delete req.headers['accept-encoding'];
            delete req.headers['if-none-match'];
            delete req.headers['if-modified-since'];

            const chunks: Buffer[] = [];
            const origWrite = res.write.bind(res);
            const origEnd = res.end.bind(res);

            res.write = ((chunk: unknown) => {
              if (chunk) {
                chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
              }
              return true;
            }) as typeof res.write;

            res.end = ((chunk?: unknown) => {
              if (chunk) {
                chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
              }
              let body = Buffer.concat(chunks).toString('utf8');
              body = body.replace(
                'transport.connect(createHMRHandler(handleMessage));',
                '/* Vite HMR WebSocket disabled behind cloud preview proxy */',
              );
              res.removeHeader('Content-Length');
              res.removeHeader('ETag');
              res.write = origWrite;
              res.end = origEnd;
              return origEnd(body);
            }) as typeof res.end;

            next();
          });
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // HMR WebSocket client is disabled behind the cloud preview proxy to avoid WebSocket errors.
      hmr: false,
      ws: false,
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
