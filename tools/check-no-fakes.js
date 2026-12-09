#!/usr/bin/env node
const fs = require('fs');
const path = require('path');

const srcDirs = [
  path.join(__dirname, '../packages'),
  path.join(__dirname, '../apps')
];

let foundFakes = false;

function scanDir(dir) {
  if (!fs.existsSync(dir)) return;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__tests__' || entry.name === 'fakes' || entry.name === 'node_modules' || entry.name === 'dist') continue;
      scanDir(fullPath);
    } else if (entry.isFile() && (entry.name.endsWith('.ts') || entry.name.endsWith('.js') || entry.name.endsWith('.tsx'))) {
      const content = fs.readFileSync(fullPath, 'utf8');
      if (/import.*(Fake|Mock|Simulate)/.test(content) || /new (Fake|Mock|Simulate)/.test(content)) {
        console.error(`ERROR: Production code file ${fullPath} references Fake/Mock/Simulate classes!`);
        foundFakes = true;
      }
    }
  }
}

srcDirs.forEach(scanDir);

if (foundFakes) {
  console.error('check-no-fakes FAILED: Production code contains references to fakes.');
  process.exit(1);
} else {
  console.log('check-no-fakes PASSED: No fakes found in production code paths.');
  process.exit(0);
}
