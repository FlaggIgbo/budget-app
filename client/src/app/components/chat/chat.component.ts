import { Component, DestroyRef, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MatToolbarModule } from '@angular/material/toolbar';
import { MatCardModule } from '@angular/material/card';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatChipsModule } from '@angular/material/chips';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import {
  ChatService,
  ChatMessage,
  ChatContextSummary,
  ChatAskResponse,
} from '../../services/chat.service';
import { AuthService } from '../../services/auth.service';
import { OfflineQueueService } from '../../services/offline-queue.service';
import { PostHogService } from '../../services/posthog.service';

@Component({
  selector: 'app-chat',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    MatToolbarModule,
    MatCardModule,
    MatButtonModule,
    MatIconModule,
    MatFormFieldModule,
    MatInputModule,
    MatChipsModule,
    MatProgressBarModule,
  ],
  template: `
    <div class="chat-page">
      <header class="page-header">
        <div class="header-text">
          <h1>AI Financial Assistant</h1>
          <p class="subtitle">
            Ask questions about your budget, spending categories, net worth, and stored bank
            statements.
          </p>
        </div>
      </header>

      <div class="prompts-section">
        <span class="prompts-label">Suggested prompts</span>
        <div class="prompt-chips">
          @for (prompt of suggestedPrompts; track prompt) {
            <button class="prompt-chip" type="button" (click)="useSuggestedPrompt(prompt)">
              <mat-icon class="chip-icon" aria-hidden="true">help_outline</mat-icon>
              <span>{{ prompt }}</span>
            </button>
          }
        </div>
      </div>

      @if (contextSummary(); as ctx) {
        <section class="panels context-panel context-card" aria-label="Live financial context">
          <div class="context-cell">
            <span class="metric-label">Net worth</span>
            <span class="metric-val measured">{{ ctx.netWorth | currency }}</span>
          </div>
          <div class="context-cell">
            <span class="metric-label">Income</span>
            <span class="metric-val measured pos">{{ ctx.thisMonthIncome | currency }}</span>
          </div>
          <div class="context-cell">
            <span class="metric-label">Expenses</span>
            <span class="metric-val measured neg">{{ ctx.thisMonthExpenses | currency }}</span>
          </div>
          <div class="context-cell">
            <span class="metric-label">Top category</span>
            <span class="metric-val">{{ ctx.topCategory }}</span>
          </div>
          <div class="context-cell">
            <span class="metric-label">Statements ({{ ctx.storageProvider | uppercase }})</span>
            <span class="metric-val measured">{{ ctx.statementsCount }} files</span>
          </div>
        </section>
      }

      <section class="panels chat-panel chat-card" aria-label="Conversation">
        <div class="messages-container">
          @for (msg of messages(); track msg.timestamp + msg.role) {
            <div
              class="message-row"
              [class.user]="msg.role === 'user'"
              [class.assistant]="msg.role === 'assistant'"
            >
              <div class="message-role">
                <mat-icon
                  class="role-icon"
                  [class.user-icon]="msg.role === 'user'"
                  aria-hidden="true"
                >
                  {{ msg.role === 'user' ? 'person' : 'smart_toy' }}
                </mat-icon>
                <span class="role-name">{{
                  msg.role === 'user' ? 'You' : 'Financial Assistant'
                }}</span>
              </div>
              <p class="message-text">{{ msg.content }}</p>
            </div>
          }

          @if (loading()) {
            <div class="thinking-state">
              <mat-progress-bar mode="indeterminate" class="chat-progress"></mat-progress-bar>
              <span class="thinking-label">Analyzing financial context…</span>
            </div>
          }

          @if (error(); as err) {
            <div class="error-banner" role="alert">
              <mat-icon aria-hidden="true">error_outline</mat-icon>
              <span>{{ err }}</span>
            </div>
          }
        </div>

        <div class="chat-footer">
          <form (ngSubmit)="sendQuestion()" class="chat-form">
            <mat-form-field appearance="outline" class="question-field" subscriptSizing="dynamic">
              <mat-label>Ask about your finances…</mat-label>
              <input
                matInput
                id="chat-question-input"
                type="text"
                [(ngModel)]="question"
                name="question"
                placeholder="How should I budget this month?"
              />
            </mat-form-field>
            <button
              mat-flat-button
              type="submit"
              class="btn-send"
              [disabled]="loading() || !question.trim()"
            >
              <mat-icon>send</mat-icon>
              <span>Ask</span>
            </button>
          </form>
        </div>
      </section>
    </div>
  `,
  styles: [
    `
      .chat-page {
        padding: var(--space-lg) var(--space-md) var(--space-2xl);
        max-width: var(--container);
        width: 100%;
        min-width: 0;
        margin: 0 auto;
        display: flex;
        flex-direction: column;
        gap: var(--space-lg);
      }
      @media (min-width: 641px) {
        .chat-page {
          padding: var(--space-xl) var(--gutter) var(--space-2xl);
        }
      }

      .header-text h1 {
        font-size: var(--text-display);
        font-weight: var(--display-weight);
        letter-spacing: var(--tracking-display);
        color: var(--color-ink);
        margin: 0;
      }
      .subtitle {
        margin-top: var(--space-2xs);
        font-size: var(--text-sm);
        color: var(--color-muted);
        max-width: 60ch;
      }

      .prompts-section {
        display: flex;
        flex-direction: column;
        gap: var(--space-xs);
      }
      .prompts-label {
        font-size: var(--text-xs);
        font-weight: 500;
        color: var(--color-muted);
      }
      .prompt-chips {
        display: flex;
        flex-wrap: wrap;
        gap: var(--space-xs);
      }
      .prompt-chip {
        display: inline-flex;
        align-items: center;
        gap: var(--space-xs);
        min-height: 36px;
        padding: var(--space-xs) var(--space-sm);
        border-radius: var(--radius-pill);
        border: var(--rule-hair) solid var(--color-rule-2);
        background: var(--color-paper-2);
        color: var(--color-ink-2);
        font-size: var(--text-sm);
        cursor: pointer;
        transition:
          background-color var(--dur-micro) var(--ease-out),
          border-color var(--dur-micro) var(--ease-out),
          color var(--dur-micro) var(--ease-out);
      }
      .prompt-chip:hover {
        background: var(--color-paper-3);
        border-color: var(--color-cool);
        color: var(--color-ink);
      }
      .chip-icon {
        font-size: 16px;
        width: 16px;
        height: 16px;
        color: var(--color-cool);
      }

      /* Live Financial Context Strip */
      .context-panel {
        grid-template-columns: repeat(5, minmax(0, 1fr));
      }
      @media (max-width: 900px) {
        .context-panel {
          grid-template-columns: repeat(2, minmax(0, 1fr));
        }
      }
      .context-cell {
        padding: var(--space-sm) var(--space-md);
        display: flex;
        flex-direction: column;
        gap: var(--space-3xs);
        min-width: 0;
      }
      .metric-label {
        font-size: var(--text-xs);
        color: var(--color-muted);
      }
      .metric-val {
        font-size: var(--text-sm);
        font-weight: 500;
        color: var(--color-ink);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .metric-val.pos {
        color: var(--color-ok);
      }
      .metric-val.neg {
        color: var(--color-bad);
      }

      /* Conversation Panel */
      .messages-container {
        display: grid;
        gap: var(--rule-hair);
        background: var(--color-rule);
      }
      .message-row {
        padding: var(--space-md) var(--space-lg);
        display: flex;
        flex-direction: column;
        gap: var(--space-xs);
        background: var(--color-paper-2);
      }
      .message-row.user {
        background: var(--color-paper-3);
      }
      .message-role {
        display: flex;
        align-items: center;
        gap: var(--space-xs);
      }
      .role-icon {
        font-size: 16px;
        width: 16px;
        height: 16px;
        color: var(--color-cool);
      }
      .role-icon.user-icon {
        color: var(--color-accent);
      }
      .role-name {
        font-size: var(--text-xs);
        font-weight: 500;
        color: var(--color-muted);
      }
      .message-text {
        font-size: var(--text-sm);
        line-height: 1.6;
        color: var(--color-ink);
        max-width: 65ch;
      }

      .thinking-state {
        padding: var(--space-md) var(--space-lg);
        background: var(--color-paper-2);
        display: flex;
        flex-direction: column;
        gap: var(--space-xs);
      }
      .thinking-label {
        font-size: var(--text-xs);
        color: var(--color-muted);
      }
      .error-banner {
        padding: var(--space-sm) var(--space-lg);
        background: var(--color-bad-soft);
        color: var(--color-bad);
        display: flex;
        align-items: center;
        gap: var(--space-xs);
        font-size: var(--text-sm);
      }

      .chat-footer {
        padding: var(--space-md) var(--space-lg);
        background: var(--color-paper-2);
      }
      .chat-form {
        display: flex;
        align-items: center;
        gap: var(--space-sm);
      }
      .question-field {
        flex: 1;
        min-width: 0;
      }
      .btn-send {
        min-height: 40px;
        background: var(--color-accent);
        color: var(--color-accent-ink);
        font-weight: 500;
      }
    `,
  ],
})
export class ChatComponent {
  suggestedPrompts = [
    'How should I budget?',
    'Where can I reduce spending this month?',
    'Summarize my net worth and cash flow',
  ];

  question = '';
  loading = signal(false);
  error = signal<string | null>(null);
  contextSummary = signal<ChatContextSummary | null>(null);
  messages = signal<ChatMessage[]>([
    {
      role: 'assistant',
      content:
        'Hi! I can analyze your linked Plaid accounts, PostgreSQL transactions, and bank statements stored in R2 / MinIO. Try asking "How should I budget?" below.',
      timestamp: '2026-11-17T12:00:00.000Z',
    },
  ]);

  constructor(
    private chatService: ChatService,
    private auth: AuthService,
    private offlineQueue: OfflineQueueService,
    private posthog: PostHogService,
    destroyRef: DestroyRef
  ) {
    // Append replayed chat answers automatically when offline queued questions sync
    this.offlineQueue.replayed$.pipe(takeUntilDestroyed(destroyRef)).subscribe((result) => {
      for (const item of result.replayed) {
        if (item.url.startsWith('/api/chat/ask') && item.responseBody) {
          const res = item.responseBody as ChatAskResponse;
          if (res.reply) {
            this.messages.set([
              ...this.messages(),
              {
                role: 'assistant',
                content: res.reply,
                timestamp: new Date().toISOString(),
              },
            ]);
          }
          if (res.contextSummary) {
            this.contextSummary.set(res.contextSummary);
          }
        }
      }
    });
  }

  useSuggestedPrompt(prompt: string) {
    this.question = prompt;
    this.sendQuestion('suggested_prompt');
  }

  sendQuestion(questionSource: 'suggested_prompt' | 'freeform' = 'freeform') {
    const trimmed = this.question.trim();
    if (!trimmed) {
      return;
    }

    const userMsg: ChatMessage = {
      role: 'user',
      content: trimmed,
      timestamp: new Date().toISOString(),
    };

    const currentHistory = [...this.messages(), userMsg];
    this.messages.set(currentHistory);
    this.question = '';
    this.loading.set(true);
    this.error.set(null);
    this.posthog.capture('financial_assistant_question_asked', { question_source: questionSource });

    this.chatService.askQuestion(trimmed, currentHistory).subscribe({
      next: (res) => {
        const assistantContent = res.queued
          ? res.message ||
            'You are offline. Your question was queued and will be sent automatically when you reconnect.'
          : res.reply || 'No response received.';
        const assistantMsg: ChatMessage = {
          role: 'assistant',
          content: assistantContent,
          timestamp: new Date().toISOString(),
        };
        this.messages.set([...this.messages(), assistantMsg]);
        if (res.contextSummary) {
          this.contextSummary.set(res.contextSummary);
        }
        this.loading.set(false);
      },
      error: (err) => {
        const message = err?.error?.error || 'Failed to get response from financial assistant';
        this.error.set(message);
        this.loading.set(false);
      },
    });
  }

  logout() {
    this.auth.logout().subscribe({
      next: () => window.location.assign('/login'),
    });
  }
}
