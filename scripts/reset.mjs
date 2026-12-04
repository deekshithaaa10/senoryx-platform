// Deletes the local database and uploaded files. The sample data comes back on the next start.
import { rmSync } from 'node:fs';
try {
  for (const d of ['.data/pg', '.data/files']) rmSync(d, { recursive: true, force: true });
  console.log('Cleared. Run "npm run dev" to start again with fresh sample data.');
} catch {
  console.error('Stop the running site first, then try again.');
  process.exitCode = 1;
}
