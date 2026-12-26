import { DataTypes, Sequelize } from 'sequelize';

export = (sequelize: Sequelize) => {
  const BudgetDefault = sequelize.define(
    'BudgetDefault',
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
      amount: {
        type: DataTypes.DECIMAL(12, 2),
        allowNull: false,
        validate: {
          min: 0,
        },
      },
      startMonth: {
        type: DataTypes.DATEONLY,
        allowNull: false,
        field: 'start_month',
        validate: {
          is: /^\d{4}-\d{2}-01$/,
        },
      },
    },
    {
      tableName: 'budget_defaults',
      underscored: true,
      indexes: [
        {
          name: 'budget_defaults_user_id_category_uidx',
          unique: true,
          fields: ['user_id', 'category'],
        },
      ],
    }
  );

  return BudgetDefault;
};
