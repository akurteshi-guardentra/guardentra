import path from 'path';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import tailwindcss from '@tailwindcss/vite';
import { isIsolatedLocalStartup } from './scripts/local-demo-startup-policy.mjs';

/**
 * Preloads the two fonts used above the fold (latin subset only), so text does
 * not wait for the stylesheet to be parsed before the font request starts.
 * Other subsets and the mono font load on demand through unicode-range.
 */
const PRELOADED_FONTS = [/inter-latin-wght-normal-[\w-]+\.woff2$/, /space-grotesk-latin-wght-normal-[\w-]+\.woff2$/];
function preloadFonts(): Plugin {
  return {
    name: 'guardentra-preload-fonts',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(_html, ctx) {
        const files = Object.keys(ctx.bundle ?? {});
        return PRELOADED_FONTS.flatMap((re) => files.filter((f) => re.test(f))).map((f) => ({
          tag: 'link',
          attrs: { rel: 'preload', as: 'font', type: 'font/woff2', href: `/${f}`, crossorigin: '' },
          injectTo: 'head' as const,
        }));
      },
    },
  };
}

export default defineConfig(({ mode }) => {
    const localOnly = isIsolatedLocalStartup(process.env);
    if (localOnly && mode !== 'development') {
      throw new Error('LOCAL_STARTUP_REFUSED: local-only runtime requires development mode');
    }
    // envDir:false does not cover this explicit call. The local demo must skip both.
    const env = localOnly ? process.env : loadEnv(mode, '.', '');
    const clientKey = localOnly || mode === 'production'
      ? ''
      : env.GEMINI_API_KEY || env.API_KEY || '';
    return {
      ...(localOnly ? { envDir: false } : {}),
      server: {
        port: parseInt(String(process.env.PORT || 8080), 10),
        // Hosted containers stay on all interfaces. The local demo is loopback only.
        host: localOnly ? '127.0.0.1' : '0.0.0.0',
      },
      test: {
        globals: true,
        environment: 'jsdom',
        setupFiles: ['./src/tests/vitest.setup.ts'],
        include:
          process.env.AUDIT_PG_INTEGRATION === '1'
            ? ['src/tests/**/*.test.{ts,tsx}']
            : ['src/tests/**/*.test.{ts,tsx}', '!src/tests/**/*.postgres.test.ts'],
        testTimeout: 15000,
      },
      plugins: [tailwindcss(), preloadFonts()],
      // Never ship Gemini keys in client production bundles — use /api/ai (server-only).
      // Local/dev may still inject for frozen client-side AI pages during sandbox work.
      define: {
        'process.env.API_KEY': JSON.stringify(clientKey),
        'process.env.GEMINI_API_KEY': JSON.stringify(clientKey),
        'process.env.APP_ENV': JSON.stringify(env.APP_ENV || mode),
      },
      resolve: {
        alias: {
          '@': path.resolve(__dirname, '.'),
        }
      },
      build: {
        rollupOptions: {
          output: {
            manualChunks(id) {
              if (!id.includes('node_modules')) return;
              // React family first — never let another vendor chunk absorb React
              // (e.g. paths under framer-motion that also contain "/react/").
              if (
                id.includes('react-dom') ||
                id.includes('react-router') ||
                id.includes('react-is') ||
                id.includes(`${path.sep}scheduler${path.sep}`) ||
                id.includes('/scheduler/') ||
                /[/\\]react[/\\]/.test(id)
              ) {
                return 'react-vendor';
              }
              // Firebase by product, so the large SDKs download in parallel instead of as
              // one 700 kB file. (Shared Firebase core code lands in the auth chunk.)
              if (/[/\\]@firebase[/\\]firestore[/\\]/.test(id)) return 'firebase-firestore';
              if (/[/\\]@firebase[/\\]auth[/\\]/.test(id)) return 'firebase-auth';
              if (/[/\\]@firebase[/\\]storage[/\\]/.test(id)) return 'firebase-storage';
              if (id.includes('firebase')) return 'firebase-vendor';
              // framer-motion / recharts / d3 stay with the lazy routes that import them.
            },
          },
          onwarn(warning, warn) {
            if (warning.code === 'MODULE_LEVEL_DIRECTIVE') {
              return;
            }
            warn(warning);
          },
        },
      }
    };
});
