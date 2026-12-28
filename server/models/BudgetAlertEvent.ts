import { DataTypes, Sequelize } from 'sequelize';
import { BUDGET_ALERT_THRESHOLDS } from '../services/notifications/notification.types';

export = (sequelize: Sequelize) => {
  // Durable ledger of budget threshold alerts already sent for a
  // (user, category, month, threshold) tuple. The unique index is what makes
  // "crossing 80% sends exactly one alert" hold even when sync runs twice.
  const BudgetAlertEvent = sequelize.define(
    'BudgetAlertEvent',
    {
      id: {
        type: DataTypes.UUID,
        defaultValue: DataTypes.UUIDV4,
        primaryKey: true,
      },
      userId: {
        type: DataTypes.UUID,
        allowNull: false,
        field: 'user_id',
        references: { model: 'users', key: 'id' },
      },
      category: {
        type: DataTypes.STRING(64),
        allowNull: false,
        validate: {
          notIn: [['Income', 'Transfer']],
        },
      },
      month: {
        type: DataTypes.DATEONLY,
        allowNull: false,
        validate: {
          is: /^\d{4}-\d{2}-01$/,
        },
      },
      threshold: {
        type: DataTypes.INTEGER,
        allowNull: false,
        validate: {
          // Derived from BUDGET_ALERT_RULES so a new tier cannot be persisted
          // before the evaluator/push copy know how to render it.
          isIn: [[...BUDGET_ALERT_THRESHOLDS] as number[]],
        },
      },
      netSpent: {
        type: DataTypes.DECIMAL(12, 2),
        allowNull: false,
        defaultValue: 0,
        field: 'net_spent',
      },
      totalAvailable: {
        type: DataTypes.DECIMAL(12, 2),
        allowNull: false,
        defaultValue: 0,
        field: 'total_available',
      },
    },
    {
      tableName: 'budget_alert_events',
      underscored: true,
      indexes: [
        {
          name: 'budget_alert_events_user_id_category_month_threshold_uidx',
          unique: true,
          fields: ['user_id', 'category', 'month', 'threshold'],
        },
      ],
    }
  );

  return BudgetAlertEvent;
};
