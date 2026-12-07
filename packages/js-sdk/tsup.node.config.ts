// Reuse the current root-only Node build, including SDK build metadata and its
// ESM require banner, without writing dist-browser or restoring retired entries.
import configs from './tsup.config';

export default configs[0];
