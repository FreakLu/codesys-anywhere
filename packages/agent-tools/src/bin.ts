#!/usr/bin/env node
import { runCli } from './cli';

if (process.argv.includes('mcp') && process.argv[2] === 'mcp') {
  void runCli(process.argv.slice(2));
} else {
  runCli(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      process.stderr.write(`Fatal error: ${String(err)}\n`);
      process.exitCode = 1;
    });
}
