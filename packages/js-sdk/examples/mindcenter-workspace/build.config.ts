export default {
  entry: { index: 'src/index.ts' },
  format: ['esm'], platform: 'browser', target: 'es2020',
  external: ['crypto', 'fs', 'path', 'os'], // Node-only fallback; browsers use Web Crypto.
  outDir: 'dist-browser', splitting: false, clean: false,
};
