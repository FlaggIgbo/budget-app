import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { ApiService } from './api.service';

export const BUDGETABLE_CATEGORIES = [
  'Food & Drink',
  'Groceries',
  'Shopping',
  'Transportation',
  'Travel',
  'Bills & Utilities',
  'Housing',
  'Entertainment',
  'Club',
  'Healthcare',
  'Personal Care',
  'Other',
] as const;

export type BudgetableCategory = (typeof BUDGETABLE_CATEGORIES)[number];

export interface CategoryBudgetStatus {
  category: string;
  target: number;
  carryOver: number;
  netSpent: number;
  available: number;
  isOverride: boolean;
  defaultTarget: number | null;
}

export interface UnbudgetedCategoryStatus {
  category: string;
  netSpent: number;
}

export interface MonthlyBudgetSummary {
  totalTarget: number;
  totalCarryOver: number;
  totalBudgeted: number;
  budgetedNetSpent: number;
  unbudgetedNetSpent: number;
  totalNetSpent: number;
  remainingBudget: number;
  daysLeft: number | null;
  dailyPace: number | null;
}

export interface MonthlyBudgetSnapshot {
  month: string; // YYYY-MM
  summary: MonthlyBudgetSummary;
  categories: CategoryBudgetStatus[];
  unbudgeted: UnbudgetedCategoryStatus[];
}

export interface BudgetDefaultResponse {
  category: string;
  amount: number;
  startMonth: string;
}

export interface BudgetMonthOverrideResponse {
  category: string;
  month: string;
  amount: number;
  isOverride: boolean;
}

function getBrowserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

@Injectable({
  providedIn: 'root',
})
export class BudgetService {
  private api = inject(ApiService);

  getMonthlyBudget(month?: string, timeZone?: string): Observable<MonthlyBudgetSnapshot> {
    const params = new URLSearchParams();
    if (month) {
      params.set('month', month);
    }
    const tz = timeZone ?? getBrowserTimeZone();
    if (tz) {
      params.set('tz', tz);
    }
    const query = params.toString();
    return this.api.get<MonthlyBudgetSnapshot>(query ? `/budgets?${query}` : '/budgets');
  }

  upsertBudgetDefault(
    category: string,
    amount: number,
    startMonth?: string,
    timeZone?: string
  ): Observable<BudgetDefaultResponse> {
    const tz = timeZone ?? getBrowserTimeZone();
    const query = tz ? `?tz=${encodeURIComponent(tz)}` : '';
    const body: { amount: number; startMonth?: string } = { amount };
    if (startMonth) {
      body.startMonth = startMonth;
    }
    return this.api.put<BudgetDefaultResponse>(
      `/budgets/defaults/${encodeURIComponent(category)}${query}`,
      body
    );
  }

  deleteBudgetDefault(category: string, timeZone?: string): Observable<void> {
    const tz = timeZone ?? getBrowserTimeZone();
    const query = tz ? `?tz=${encodeURIComponent(tz)}` : '';
    return this.api.delete<void>(`/budgets/defaults/${encodeURIComponent(category)}${query}`);
  }

  upsertBudgetMonthOverride(
    month: string,
    category: string,
    amount: number
  ): Observable<BudgetMonthOverrideResponse> {
    return this.api.put<BudgetMonthOverrideResponse>(
      `/budgets/months/${encodeURIComponent(month)}/${encodeURIComponent(category)}`,
      { amount }
    );
  }

  deleteBudgetMonthOverride(month: string, category: string): Observable<void> {
    return this.api.delete<void>(
      `/budgets/months/${encodeURIComponent(month)}/${encodeURIComponent(category)}`
    );
  }
}
