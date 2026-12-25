import { categorizeTransaction } from '../categorization';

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
