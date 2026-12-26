import { DataTypes, Sequelize } from 'sequelize';

export = (sequelize: Sequelize) => {
  const BudgetMonth = sequelize.define(
    'BudgetMonth',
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
      amount: {
        type: DataTypes.DECIMAL(12, 2),
        allowNull: false,
        validate: {
          min: 0,
        },
      },
      isOverride: {
        type: DataTypes.BOOLEAN,
        allowNull: false,
        defaultValue: true,
        field: 'is_override',
      },
    },
    {
      tableName: 'budget_months',
      underscored: true,
      indexes: [
        {
          name: 'budget_months_user_id_category_month_uidx',
          unique: true,
          fields: ['user_id', 'category', 'month'],
        },
        {
          name: 'budget_months_user_id_month_idx',
          fields: ['user_id', 'month'],
        },
      ],
    }
  );

  return BudgetMonth;
};
