import path = require('path');
import { QueryInterface, Sequelize } from 'sequelize';
import { SequelizeStorage, Umzug } from 'umzug';
import db = require('../../models');

export type MigrationContext = QueryInterface;

export function createMigrator(sequelize: Sequelize = db.sequelize) {
  const migrationsGlob = path.join(path.resolve(__dirname, '../..'), 'migrations', '*.ts');

  return new Umzug<MigrationContext>({
    migrations: {
      glob: migrationsGlob,
    },
    context: sequelize.getQueryInterface(),
    storage: new SequelizeStorage({ sequelize }),
    logger: console,
  });
}

export async function runMigrations(sequelize: Sequelize = db.sequelize) {
  const migrator = createMigrator(sequelize);
  return await migrator.up();
}

export async function revertLastMigration(sequelize: Sequelize = db.sequelize) {
  const migrator = createMigrator(sequelize);
  return await migrator.down();
}

export async function getMigrationStatus(sequelize: Sequelize = db.sequelize) {
  const migrator = createMigrator(sequelize);
  const [executed, pending] = await Promise.all([migrator.executed(), migrator.pending()]);
  return {
    executed: executed.map((m) => m.name),
    pending: pending.map((m) => m.name),
  };
}
