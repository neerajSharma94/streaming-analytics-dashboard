// One-shot container entrypoint: apply migrations, then seed the demo account.
import { createPool, migrate, seed } from '@driftline/db';

const pool = createPool({ max: 2, applicationName: 'driftline-migrate' });
try {
  const applied = await migrate(pool);
  console.warn(applied.length ? `applied migrations: ${applied.join(', ')}` : 'schema up to date');
  if (process.env.SEED_DEMO !== 'false') {
    const r = await seed(pool);
    console.warn(`demo data ready: ${r.projects.map((p) => p.slug).join(', ')}`);
  }
} finally {
  await pool.end();
}
