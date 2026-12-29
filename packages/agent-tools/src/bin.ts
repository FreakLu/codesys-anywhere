#!/usr/bin/env node
import { runCli } from './cli';

runCli(process.argv.slice(2))
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err) => {
    process.stderr.write(`Fatal error: ${String(err)}\n`);
    process.exitCode = 1;
  });
