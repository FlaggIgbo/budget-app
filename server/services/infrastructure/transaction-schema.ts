import { DataTypes, Sequelize } from 'sequelize';

export const TRANSACTION_COLUMNS_TO_ENSURE = [
  {
    name: 'raw_description',
    definition: { type: DataTypes.STRING, allowNull: true },
  },
  {
    name: 'plaid_merchant_name',
    definition: { type: DataTypes.STRING, allowNull: true },
  },
  {
    name: 'plaid_category',
    definition: { type: DataTypes.STRING, allowNull: true },
  },
  {
    name: 'plaid_detailed_category',
    definition: { type: DataTypes.STRING, allowNull: true },
  },
  {
    name: 'location',
    definition: { type: DataTypes.JSONB, allowNull: true },
  },
  {
    name: 'pending',
    definition: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  },
  {
    name: 'category_source',
    definition: { type: DataTypes.STRING(16), allowNull: false, defaultValue: 'plaid' },
  },
  {
    name: 'description_source',
    definition: { type: DataTypes.STRING(16), allowNull: false, defaultValue: 'plaid' },
  },
];

// Ensure existing transactions tables gain raw Plaid, provenance, and pending columns
// cleanly without destructive sync.
export async function ensureTransactionColumns(sequelize: Sequelize): Promise<string[]> {
  const queryInterface = sequelize.getQueryInterface();
  const tableDesc = await queryInterface.describeTable('transactions');
  const added: string[] = [];

  for (const col of TRANSACTION_COLUMNS_TO_ENSURE) {
    if (!tableDesc[col.name]) {
      await queryInterface.addColumn('transactions', col.name, col.definition);
      added.push(col.name);
    }
  }

  return added;
}
