/// <reference types="vitest/config" />
import { fileURLToPath } from 'node:url';
import path, { dirname } from 'path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import svgr from 'vite-plugin-svgr';
import tsconfigPaths from 'vite-tsconfig-paths';

const __dirname = dirname(fileURLToPath(import.meta.url));

export default defineConfig(({ mode }) => {
  const isProduction = mode === 'production';
  const reactCompilerConfig = {
    compilationMode: 'annotation',
    target: '18',
    panicThreshold: isProduction ? 'none' : 'critical_errors',
    logger: {
      logEvent(filename: string | null, event: { kind: string }) {
        if (!isProduction && event.kind === 'CompileError') {
          console.error(
            `[React Compiler] Skipped ${filename ?? 'unknown file'}`,
          );
        }
      },
    },
  };

  return {
    plugins: [
      react({
        babel: {
          // Resolve babel plugins from this package, not the working
          // directory: the server runs vite from server/ in development.
          cwd: __dirname,
          plugins: [['babel-plugin-react-compiler', reactCompilerConfig]],
        },
      }),
      svgr(),
      tsconfigPaths(),
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, './src'),
        // Redirect `recharts-scale/es6/getNiceTickValues` through our wrapper so
        // we can recover from upstream's DecimalError "Division by zero" on
        // degenerate chart domains. See `src/rechartsScaleWrapper.js`.
        'recharts-scale/es6/getNiceTickValues': path.resolve(
          __dirname,
          './src/rechartsScaleWrapper.js',
        ),
      },
    },
    build: {
      outDir: 'build',
      sourcemap: process.env.VITE_SOURCEMAP === 'true',
    },
    server: {
      proxy: {
        '/api': {
          target: 'http://localhost:8080',
          changeOrigin: true,
        },
      },
    },
    test: {
      globals: true,
      clearMocks: true,
      environment: 'jsdom',
      setupFiles: './src/setupTests.ts',
      typecheck: {
        tsconfig: './tsconfig.test.json',
      },
      coverage: {
        provider: 'v8',
        reportsDirectory: 'reports/coverage-unit',
        // Source extensions only: v8 tries to parse every included file, and
        // non-code files under src/ (images, clippings) fail to parse.
        include: ['src/**/*.{ts,tsx,js,jsx}'],
        exclude: [
          'src/graphql/generated.ts',
          'src/**/*.test.{ts,tsx,js,jsx}',
          'src/**/*.stories.{ts,tsx,js,jsx}',
          'src/setupTests.ts',
        ],
        // Repo-relative lcov paths, so Codecov needs no path mapping.
        reporter: [
          'text-summary',
          ['lcov', { projectRoot: '..' }],
          'json-summary',
        ],
      },
    },
  };
});
