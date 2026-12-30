import { fileURLToPath } from 'node:url';

export default {
  plugins: {
    // An explicit path, so tailwind finds its config when vite runs from
    // another directory (the server runs it from server/ in development).
    tailwindcss: {
      config: fileURLToPath(new URL('./tailwind.config.mjs', import.meta.url)),
    },
    autoprefixer: {},
  },
};
