import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

const scriptPath =
  process.env.SPEC_KEEPER_LEDGER ||
  path.join(os.homedir(), '.agents', 'skills', 'spec-keeper', 'scripts', 'ledger.mjs');

if (!fs.existsSync(scriptPath)) {
  console.error('spec-keeper ledger.mjs not found; set SPEC_KEEPER_LEDGER to run ledger checks');
  process.exit(1);
}

execFileSync(process.execPath, [scriptPath, 'check', 'docs/init.ledger.json', '--root', '.', '--run'], {
  stdio: 'inherit'
});
