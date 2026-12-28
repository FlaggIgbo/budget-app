import '../config/loadEnv';
import { Sequelize, Dialect } from 'sequelize';
import dbConfig = require('../config/db.config');
import defineUser = require('./User');
import defineEnrollment = require('./Enrollment');
import defineAccount = require('./Account');
import defineTransaction = require('./Transaction');
import definePushSubscription = require('./PushSubscription');
import defineOutboxEvent = require('./OutboxEvent');
import defineRule = require('./Rule');
import defineBudgetDefault = require('./BudgetDefault');
import defineBudgetMonth = require('./BudgetMonth');
import defineBudgetAlertEvent = require('./BudgetAlertEvent');

// Connect to database
const isRemoteUrl =
  process.env.DATABASE_URL &&
  !process.env.DATABASE_URL.includes('localhost') &&
  !process.env.DATABASE_URL.includes('127.0.0.1');

let sequelize: Sequelize;
if (process.env.DATABASE_URL) {
  // Use connection string if provided
  sequelize = new Sequelize(process.env.DATABASE_URL, {
    dialect: 'postgres',
    dialectOptions: isRemoteUrl ? { ssl: { require: true, rejectUnauthorized: false } } : {},
    pool: dbConfig.pool,
  });
} else {
  // Use separate config values for local Postgres
  sequelize = new Sequelize(dbConfig.DB, dbConfig.USER, dbConfig.PASSWORD, {
    host: dbConfig.HOST,
    port: Number(dbConfig.PORT),
    dialect: dbConfig.dialect as Dialect,
    pool: dbConfig.pool,
  });
}

// Models are built with sequelize.define() and carry custom static helpers
// (e.g. User.normalizePhone, User.toPublicUser), so they are typed loosely.
type AnyModel = any;

interface Db {
  sequelize: Sequelize;
  Sequelize: typeof Sequelize;
  User: AnyModel;
  Enrollment: AnyModel;
  Account: AnyModel;
  Transaction: AnyModel;
  PushSubscription: AnyModel;
  OutboxEvent: AnyModel;
  Rule: AnyModel;
  BudgetDefault: AnyModel;
  BudgetMonth: AnyModel;
  BudgetAlertEvent: AnyModel;
}

// Load models (auth sessions are stored in Redis with a 1-hour TTL)
const db: Db = {
  sequelize,
  Sequelize,
  User: defineUser(sequelize),
  Enrollment: defineEnrollment(sequelize),
  Account: defineAccount(sequelize),
  Transaction: defineTransaction(sequelize),
  PushSubscription: definePushSubscription(sequelize),
  OutboxEvent: defineOutboxEvent(sequelize),
  Rule: defineRule(sequelize),
  BudgetDefault: defineBudgetDefault(sequelize),
  BudgetMonth: defineBudgetMonth(sequelize),
  BudgetAlertEvent: defineBudgetAlertEvent(sequelize),
};

// Link models together with cascade delete on disconnect
db.User.hasMany(db.Enrollment, { foreignKey: 'userId', onDelete: 'CASCADE' });
db.Enrollment.belongsTo(db.User, { foreignKey: 'userId' });

db.User.hasMany(db.Account, { foreignKey: 'userId', onDelete: 'CASCADE' });
db.Account.belongsTo(db.User, { foreignKey: 'userId' });

db.User.hasMany(db.Transaction, { foreignKey: 'userId', onDelete: 'CASCADE' });
db.Transaction.belongsTo(db.User, { foreignKey: 'userId' });

db.User.hasMany(db.PushSubscription, { foreignKey: 'userId', onDelete: 'CASCADE' });
db.PushSubscription.belongsTo(db.User, { foreignKey: 'userId' });

db.User.hasMany(db.Rule, { foreignKey: 'userId', onDelete: 'CASCADE' });
db.Rule.belongsTo(db.User, { foreignKey: 'userId' });

db.User.hasMany(db.BudgetDefault, { foreignKey: 'userId', onDelete: 'CASCADE' });
db.BudgetDefault.belongsTo(db.User, { foreignKey: 'userId' });

db.User.hasMany(db.BudgetMonth, { foreignKey: 'userId', onDelete: 'CASCADE' });
db.BudgetMonth.belongsTo(db.User, { foreignKey: 'userId' });

db.User.hasMany(db.BudgetAlertEvent, { foreignKey: 'userId', onDelete: 'CASCADE' });
db.BudgetAlertEvent.belongsTo(db.User, { foreignKey: 'userId' });

db.Rule.hasMany(db.Transaction, { foreignKey: 'matchedRuleId', onDelete: 'SET NULL' });
db.Transaction.belongsTo(db.Rule, { foreignKey: 'matchedRuleId' });

db.Enrollment.hasMany(db.Account, {
  foreignKey: 'enrollmentId',
  sourceKey: 'enrollmentId',
  onDelete: 'CASCADE',
});
db.Account.belongsTo(db.Enrollment, {
  foreignKey: 'enrollmentId',
  targetKey: 'enrollmentId',
});

db.Enrollment.hasMany(db.Transaction, {
  foreignKey: 'enrollmentId',
  sourceKey: 'enrollmentId',
  onDelete: 'CASCADE',
});
db.Transaction.belongsTo(db.Enrollment, {
  foreignKey: 'enrollmentId',
  targetKey: 'enrollmentId',
});

export = db;
