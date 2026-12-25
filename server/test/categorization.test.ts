import { describe, it } from 'node:test';
import assert = require('node:assert');
import {
  CANONICAL_CATEGORIES,
  categorizeTransaction,
  cleanMerchantDescription,
  isValidCategory,
  mapPlaidCategoryToCanonical,
} from '../services/categorization';
import { backfillLegacyTransactions } from '../services/infrastructure/transaction-schema';

describe('Categorization Engine', () => {
  it('exposes a single canonical category list and validates membership', () => {
    assert.ok(CANONICAL_CATEGORIES.includes('Food & Drink'));
    assert.ok(CANONICAL_CATEGORIES.includes('Club'));
    assert.ok(CANONICAL_CATEGORIES.includes('Transfer'));
    assert.strictEqual(isValidCategory('Food & Drink'), true);
    assert.strictEqual(isValidCategory('Food And Drink'), false);
    assert.strictEqual(isValidCategory('Transfer Out'), false);
    assert.strictEqual(isValidCategory(''), false);
  });

  it('cleans common payment-processor prefixes, codes, and trailing locations', () => {
    const toast = cleanMerchantDescription('TST* NOMANS LIC NY');
    assert.strictEqual(toast.description, 'Nomans');
    assert.strictEqual(toast.source, 'rule');

    const square = cleanMerchantDescription('SQ *BLUE BOTTLE');
    assert.strictEqual(square.description, 'Blue Bottle');
    assert.strictEqual(square.source, 'rule');

    const amazon = cleanMerchantDescription('AMZN Mktp US*2K9X1AB');
    assert.strictEqual(amazon.description, 'Amazon');
    assert.strictEqual(amazon.source, 'rule');

    const cleanPlaid = cleanMerchantDescription('WHOLEFDS #10234', 'Whole Foods Market');
    assert.strictEqual(cleanPlaid.description, 'Whole Foods Market');
    assert.strictEqual(cleanPlaid.source, 'plaid');
  });

  it('maps Plaid detailed, primary, and legacy category labels to canonical categories', () => {
    assert.strictEqual(
      mapPlaidCategoryToCanonical('FOOD_AND_DRINK', 'FOOD_AND_DRINK_GROCERIES'),
      'Groceries'
    );
    assert.strictEqual(mapPlaidCategoryToCanonical('FOOD_AND_DRINK'), 'Food & Drink');
    assert.strictEqual(mapPlaidCategoryToCanonical('TRANSFER_OUT'), 'Transfer');
    assert.strictEqual(mapPlaidCategoryToCanonical('TRANSFER_IN'), 'Transfer');
    assert.strictEqual(mapPlaidCategoryToCanonical('Food And Drink'), 'Food & Drink');
    assert.strictEqual(mapPlaidCategoryToCanonical('Transfer Out'), 'Transfer');
    assert.strictEqual(
      mapPlaidCategoryToCanonical('RENT_AND_UTILITIES', 'RENT_AND_UTILITIES_RENT'),
      'Housing'
    );
    assert.strictEqual(mapPlaidCategoryToCanonical('UNKNOWN_STUFF'), 'Other');
  });

  it('applies location + merchant rules (Refuge in Brooklyn -> Club) and falls back to Plaid elsewhere', () => {
    const brooklynClub = categorizeTransaction({
      rawDescription: 'SQ *REFUGE',
      plaidCategory: 'FOOD_AND_DRINK',
      location: { city: 'Brooklyn', region: 'NY' },
      amount: -42.5,
    });
    assert.strictEqual(brooklynClub.description, 'Refuge');
    assert.strictEqual(brooklynClub.category, 'Club');
    assert.strictEqual(brooklynClub.categorySource, 'rule');
    assert.strictEqual(brooklynClub.matchedRuleId, 'refuge-brooklyn-club');

    const otherCity = categorizeTransaction({
      rawDescription: 'SQ *REFUGE',
      plaidCategory: 'FOOD_AND_DRINK',
      location: { city: 'Austin', region: 'TX' },
      amount: -42.5,
    });
    assert.strictEqual(otherCity.description, 'Refuge');
    assert.strictEqual(otherCity.category, 'Food & Drink');
    assert.strictEqual(otherCity.categorySource, 'plaid');
    assert.strictEqual(otherCity.matchedRuleId, null);
  });

  it('backfills legacy rows without overwriting user-edited fields', async () => {
    const updates: Record<string, any> = {};
    const fakeRows = [
      {
        transactionId: 'legacy_1',
        description: 'TST* NOMANS LIC NY',
        rawDescription: null,
        plaidCategory: null,
        category: 'Food And Drink',
        categorySource: 'plaid',
        descriptionSource: 'plaid',
        amount: -28.0,
        update: async (patch: Record<string, any>) => {
          updates.legacy_1 = patch;
        },
      },
      {
        transactionId: 'legacy_2',
        description: 'My Custom Name',
        rawDescription: null,
        plaidCategory: null,
        category: 'Club',
        categorySource: 'user',
        descriptionSource: 'user',
        amount: -50.0,
        update: async (patch: Record<string, any>) => {
          updates.legacy_2 = patch;
        },
      },
    ];

    const fakeModel = {
      findAll: async () => fakeRows,
    };

    const count = await backfillLegacyTransactions(fakeModel);
    assert.strictEqual(count, 2);
    assert.strictEqual(updates.legacy_1.rawDescription, 'TST* NOMANS LIC NY');
    assert.strictEqual(updates.legacy_1.description, 'Nomans');
    assert.strictEqual(updates.legacy_1.descriptionSource, 'rule');
    assert.strictEqual(updates.legacy_1.category, 'Food & Drink');
    assert.strictEqual(updates.legacy_1.categorySource, 'plaid');

    assert.strictEqual(updates.legacy_2.description, 'My Custom Name');
    assert.strictEqual(updates.legacy_2.descriptionSource, 'user');
    assert.strictEqual(updates.legacy_2.category, 'Club');
    assert.strictEqual(updates.legacy_2.categorySource, 'user');
  });
});
