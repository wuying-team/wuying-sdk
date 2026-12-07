#!/usr/bin/env node
import { main } from '../src/main.mjs';

// All persistent state is private to the invoking OS user.
process.umask(0o077);
process.stdout.on('error', error => {
  if (error.code === 'EPIPE') process.exit(0);
  else throw error;
});
process.exitCode = await main();
