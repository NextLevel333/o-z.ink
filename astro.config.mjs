// @ts-check
import { defineConfig } from 'astro/config';

export default defineConfig({
  site: 'https://o-z.ink',
  output: 'static',
  // Keep generated HTML close to the original markup for faithful migration comparison.
  compressHTML: false,
});
