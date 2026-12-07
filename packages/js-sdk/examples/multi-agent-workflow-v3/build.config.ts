export default {
  entry: { index: 'src/index.ts' },
  format: ['esm'], platform: 'browser', target: 'es2020',
  external: ['crypto', 'fs', 'path', 'os'],
  outDir: 'dist-browser/v3', splitting: false, clean: false,
};
