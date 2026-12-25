import '../config/loadEnv';
import db = require('../models');
import {
  getMigrationStatus,
  revertLastMigration,
  runMigrations,
} from '../services/infrastructure/migration-runner';

async function main() {
  const command = process.argv[2] || 'up';

  try {
    await db.sequelize.authenticate();

    if (command === 'up') {
      const executed = await runMigrations(db.sequelize);
      console.log(
        executed.length > 0
          ? `Applied ${executed.length} migration(s): ${executed.map((m) => m.name).join(', ')}`
          : 'No pending migrations.'
      );
    } else if (command === 'down') {
      const reverted = await revertLastMigration(db.sequelize);
      console.log(
        reverted.length > 0
          ? `Reverted migration: ${reverted.map((m) => m.name).join(', ')}`
          : 'No executed migrations to revert.'
      );
    } else if (command === 'status') {
      const status = await getMigrationStatus(db.sequelize);
      console.log('Executed migrations:', status.executed);
      console.log('Pending migrations:', status.pending);
    } else {
      console.error(`Unknown migration command: ${command}. Use: up | down | status`);
      process.exitCode = 1;
    }
  } catch (err) {
    console.error('Migration command failed:', err instanceof Error ? err.message : err);
    process.exitCode = 1;
  } finally {
    await db.sequelize.close();
  }
}

void main();
