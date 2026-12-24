import { DataTypes, Sequelize } from 'sequelize';
import { categorizeTransaction } from '../categorization';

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

// One-time idempotent backfill for legacy transactions created before raw_description
// and canonical categories were introduced.
export async function backfillLegacyTransactions(TransactionModel: any): Promise<number> {
  const legacyRows = await TransactionModel.findAll({
    where: { rawDescription: null },
  });

  let updatedCount = 0;
  for (const row of legacyRows) {
    const rawDescription = row.description || 'Transaction';
    const plaidCategory = row.plaidCategory || row.category || null;
    const categorized = categorizeTransaction({
      rawDescription,
      plaidMerchantName: row.plaidMerchantName || null,
      plaidCategory,
      plaidDetailedCategory: row.plaidDetailedCategory || null,
      location: row.location || null,
      amount: parseFloat(String(row.amount ?? 0)) || 0,
    });

    const preserveUserCategory = row.categorySource === 'user';
    const preserveUserDescription = row.descriptionSource === 'user';

    await row.update({
      rawDescription,
      plaidCategory,
      description: preserveUserDescription ? row.description : categorized.description,
      descriptionSource: preserveUserDescription ? 'user' : categorized.descriptionSource,
      category: preserveUserCategory ? row.category : categorized.category,
      categorySource: preserveUserCategory ? 'user' : categorized.categorySource,
    });
    updatedCount += 1;
  }

  return updatedCount;
}
