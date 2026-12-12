import { defineConfig } from 'vite';

// base './' so the build runs from a subfolder or iframe (itch.io) and from GitHub Pages
export default defineConfig({
  base: './',
  test: { environment: 'node' },
});
