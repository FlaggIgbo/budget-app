import { DataTypes } from 'sequelize';

export = (sequelize) => {
  // Transaction table stores synced bank transactions so we don't hit the bank API on every page load
  const Transaction = sequelize.define(
    'Transaction',
    {
      id: {
        type: DataTypes.UUID,
        defaultValue: DataTypes.UUIDV4,
        primaryKey: true,
      },
      transactionId: {
        type: DataTypes.STRING,
        allowNull: false,
        unique: true,
        field: 'transaction_id',
      },
      accountId: {
        type: DataTypes.STRING,
        allowNull: false,
        field: 'account_id',
      },
      enrollmentId: {
        type: DataTypes.STRING,
        allowNull: false,
        field: 'enrollment_id',
      },
      userId: {
        type: DataTypes.UUID,
        allowNull: false,
        field: 'user_id',
        references: { model: 'users', key: 'id' },
      },
      date: {
        type: DataTypes.DATEONLY,
        allowNull: false,
      },
      description: {
        type: DataTypes.STRING,
        allowNull: false,
      },
      rawDescription: {
        type: DataTypes.STRING,
        allowNull: true,
        field: 'raw_description',
      },
      plaidMerchantName: {
        type: DataTypes.STRING,
        allowNull: true,
        field: 'plaid_merchant_name',
      },
      amount: {
        type: DataTypes.DECIMAL(12, 2),
        allowNull: false,
        defaultValue: 0,
      },
      category: {
        type: DataTypes.STRING,
        defaultValue: 'Other',
      },
      plaidCategory: {
        type: DataTypes.STRING,
        allowNull: true,
        field: 'plaid_category',
      },
      plaidDetailedCategory: {
        type: DataTypes.STRING,
        allowNull: true,
        field: 'plaid_detailed_category',
      },
      location: {
        type: DataTypes.JSONB,
        allowNull: true,
      },
      pending: {
        type: DataTypes.BOOLEAN,
        allowNull: false,
        defaultValue: false,
      },
      categorySource: {
        type: DataTypes.STRING(16),
        allowNull: false,
        defaultValue: 'plaid',
        field: 'category_source',
      },
      descriptionSource: {
        type: DataTypes.STRING(16),
        allowNull: false,
        defaultValue: 'plaid',
        field: 'description_source',
      },
      accountName: {
        type: DataTypes.STRING,
        field: 'account_name',
      },
      institutionName: {
        type: DataTypes.STRING,
        field: 'institution_name',
      },
      matchedRuleId: {
        type: DataTypes.UUID,
        allowNull: true,
        field: 'matched_rule_id',
      },
    },
    {
      tableName: 'transactions',
      underscored: true,
      indexes: [
        {
          name: 'transactions_user_id_date_id_idx',
          fields: [
            { name: 'user_id' },
            { name: 'date', order: 'DESC' },
            { name: 'id', order: 'DESC' },
          ],
        },
        { fields: ['account_id'] },
        { fields: ['enrollment_id'] },
        { fields: ['transaction_id'], unique: true },
        { fields: ['matched_rule_id'] },
      ],
    }
  );

  return Transaction;
};
