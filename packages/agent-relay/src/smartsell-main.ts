#!/usr/bin/env node
// Entry for `smartsell` (the esbuild bundle dist/smartsell.mjs and bin/smartsell.mjs): the posting tools as a command line (E52).
import { smartsellMain } from './smartsell-cli.ts';

process.on('SIGTERM', () => process.exit(143));
smartsellMain({ argv: process.argv.slice(2), stdout: process.stdout, stderr: process.stderr, env: process.env })
  .then(code => { process.exitCode = code; });
