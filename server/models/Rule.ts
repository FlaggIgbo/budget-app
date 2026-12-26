import { DataTypes } from 'sequelize';

export = (sequelize) => {
  const Rule = sequelize.define(
    'Rule',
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
      name: {
        type: DataTypes.STRING,
        allowNull: false,
      },
      priority: {
        type: DataTypes.INTEGER,
        allowNull: false,
        defaultValue: 0,
      },
      matchType: {
        type: DataTypes.STRING(8),
        allowNull: false,
        defaultValue: 'ALL',
        field: 'match_type',
        validate: {
          isIn: [['ALL', 'ANY']],
        },
      },
      conditions: {
        type: DataTypes.JSONB,
        allowNull: false,
        defaultValue: [],
      },
      action: {
        type: DataTypes.JSONB,
        allowNull: false,
      },
    },
    {
      tableName: 'rules',
      underscored: true,
      indexes: [
        {
          name: 'rules_user_id_priority_idx',
          fields: [{ name: 'user_id' }, { name: 'priority', order: 'ASC' }],
        },
      ],
    }
  );

  return Rule;
};
