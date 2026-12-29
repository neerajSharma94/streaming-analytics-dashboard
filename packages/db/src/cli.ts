import { createPool } from './pool.js';
import { migrate } from './migrate.js';
import { seed } from './seed.js';

const cmd = process.argv[2];
const pool = createPool({ max: 2, applicationName: 'driftline-cli' });
try {
  if (cmd === 'migrate' || cmd === 'setup') {
    const applied = await migrate(pool);
    console.warn(applied.length ? `applied: ${applied.join(', ')}` : 'schema up to date');
  }
  if (cmd === 'seed' || cmd === 'setup') {
    const r = await seed(pool);
    console.warn(`seeded demo user #${r.userId}, projects: ${r.projects.map((p) => `${p.slug}#${p.id}`).join(', ')}`);
  }
  if (!['migrate', 'seed', 'setup'].includes(cmd ?? '')) {
    console.error('usage: cli.ts migrate|seed|setup');
    process.exitCode = 2;
  }
} finally {
  await pool.end();
}
