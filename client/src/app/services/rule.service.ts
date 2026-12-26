import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { ApiService } from './api.service';

export interface RuleCondition {
  field: 'merchant' | 'bank_text' | 'raw_description' | 'account' | 'account_id' | 'amount';
  operator: RuleOperator;
  value?: string | number | boolean | null;
  direction?: 'incoming' | 'outgoing' | 'all';
}

export type RuleOperator =
  | 'equals'
  | 'contains'
  | 'starts_with'
  | 'ends_with'
  | 'regex'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'between'
  | 'incoming'
  | 'outgoing';

export interface RuleAction {
  type: string;
  targetCategory: string;
  [key: string]: unknown;
}

export interface UserRule {
  id: string;
  userId: string;
  name: string;
  priority: number;
  matchType: 'ALL' | 'ANY';
  conditions: RuleCondition[];
  action: RuleAction;
  createdAt?: string;
  updatedAt?: string;
}

export interface CreateRulePayload {
  name: string;
  conditions: RuleCondition[];
  action: RuleAction;
  matchType?: 'ALL' | 'ANY';
  priority?: number;
  applyToPast?: boolean;
  overwriteManual?: boolean;
}

@Injectable({
  providedIn: 'root',
})
export class RuleService {
  private api = inject(ApiService);

  getRules(): Observable<UserRule[]> {
    return this.api.get<UserRule[]>('/bank/rules');
  }

  createRule(
    payload: CreateRulePayload
  ): Observable<{ rule: UserRule; backfillEnqueued: boolean }> {
    return this.api.post<{ rule: UserRule; backfillEnqueued: boolean }>('/bank/rules', payload);
  }

  updateRule(
    ruleId: string,
    payload: Partial<CreateRulePayload>
  ): Observable<{ rule: UserRule; backfillEnqueued: boolean }> {
    return this.api.patch<{ rule: UserRule; backfillEnqueued: boolean }>(
      `/bank/rules/${encodeURIComponent(ruleId)}`,
      payload
    );
  }

  reorderRules(ruleIds: string[]): Observable<UserRule[]> {
    return this.api.put<UserRule[]>('/bank/rules/reorder', { ruleIds });
  }

  deleteRule(ruleId: string): Observable<void> {
    return this.api.delete<void>(`/bank/rules/${encodeURIComponent(ruleId)}`);
  }

  applyRuleToPast(
    ruleId: string,
    overwriteManual = false
  ): Observable<{ message: string; ruleId: string }> {
    return this.api.post<{ message: string; ruleId: string }>(
      `/bank/rules/${encodeURIComponent(ruleId)}/apply`,
      { overwriteManual }
    );
  }
}
