import fs = require('fs');
import path = require('path');

// Load local env files via native Node.js process.loadEnvFile() before any other
// module reads process.env. Node's loadEnvFile() never overwrites existing vars,
// so loading higher-precedence files first lets .env.local (e.g., from `neon deploy`)
// override .env while keeping explicit shell env vars authoritative.
// Skip .env.local during unit tests so test suites never hit a live Neon branch.
if (typeof process.loadEnvFile === 'function') {
  const serverDir = path.resolve(__dirname, '..');
  const rootDir = path.resolve(serverDir, '..');
  const envCandidates =
    process.env.NODE_ENV === 'test'
      ? [path.join(serverDir, '.env')]
      : [
          path.join(serverDir, '.env.local'),
          path.join(rootDir, '.env.local'),
          path.join(serverDir, '.env'),
          path.join(rootDir, '.env'),
        ];

  for (const envFilePath of envCandidates) {
    if (fs.existsSync(envFilePath)) {
      process.loadEnvFile(envFilePath);
    }
  }
}
