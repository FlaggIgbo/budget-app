import { Injectable, signal } from '@angular/core';
import { Subject } from 'rxjs';

export const OFFLINE_DB_NAME = 'budget-app-offline-db';
export const OFFLINE_DB_VERSION = 3;
export const MUTATION_STORE = 'mutation_queue';
export const DROPPED_STORE = 'dropped_actions';
export const PUSH_STATE_STORE = 'push_state';
export const OFFLINE_SYNC_TAG = 'budget-app-offline-queue';
const MAX_RETRIES = 5;

const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

// Auth, OTP, passkey, and ephemeral Plaid Link token endpoints must not be queued offline
const EXCLUDED_QUEUE_PREFIXES = [
  '/api/auth/',
  '/api/otp/',
  '/api/profile/contact/',
  '/api/profile/passkey',
  '/api/bank/link-token',
  '/api/bank/exchange-token',
];

export interface QueuedMutation {
  id?: number;
  url: string;
  method: 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body: unknown;
  headers: Record<string, string>;
  createdAt: number;
  retries: number;
}

export interface QueuedMutationResponse {
  ok: true;
  queued: true;
  queueId: number;
  message: string;
}

export interface ReplayedMutationItem {
  id?: number;
  url: string;
  method: string;
  status: number;
  responseBody?: unknown;
}

export interface DroppedMutationItem {
  id?: number;
  url: string;
  method: string;
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
  responseBody?: unknown;
  retries?: number;
  droppedAt?: number;
}

async function readResponseBody(res: Response): Promise<unknown> {
  try {
    const text = await res.clone().text();
    if (!text) {
      return null;
    }
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  } catch {
    return null;
  }
}

export interface OfflineQueueReplayResult {
  replayed: ReplayedMutationItem[];
  dropped: DroppedMutationItem[];
  pendingCount: number;
}

interface SyncManagerLike {
  register(tag: string): Promise<void>;
}

interface ServiceWorkerRegistrationWithSync extends ServiceWorkerRegistration {
  sync?: SyncManagerLike;
}

// IndexedDB-backed offline mutation queue with Service Worker Background Sync & online-event replay
@Injectable({ providedIn: 'root' })
export class OfflineQueueService {
  private readonly isOnlineSignal = signal<boolean>(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  private readonly pendingCountSignal = signal<number>(0);
  private readonly syncingSignal = signal<boolean>(false);
  private readonly droppedActionsSignal = signal<DroppedMutationItem[]>([]);
  private readonly replayedSubject = new Subject<OfflineQueueReplayResult>();

  private activeFlushPromise: Promise<OfflineQueueReplayResult> | null = null;
  private queuedFlushPending = false;
  private memoryFallback: QueuedMutation[] = [];
  private memoryDroppedFallback: DroppedMutationItem[] = [];
  private memoryIdSeq = 1;

  readonly isOnline = this.isOnlineSignal.asReadonly();
  readonly pendingCount = this.pendingCountSignal.asReadonly();
  readonly syncing = this.syncingSignal.asReadonly();
  readonly droppedActions = this.droppedActionsSignal.asReadonly();
  readonly replayed$ = this.replayedSubject.asObservable();

  constructor() {
    if (typeof window !== 'undefined') {
      window.addEventListener('online', () => {
        this.isOnlineSignal.set(true);
        void this.flushQueue();
      });

      window.addEventListener('offline', () => {
        this.isOnlineSignal.set(false);
      });

      if ('serviceWorker' in navigator && navigator.serviceWorker) {
        navigator.serviceWorker.addEventListener('message', (event: MessageEvent) => {
          const data = event.data as
            | ({ type: 'OFFLINE_QUEUE_UPDATED'; pendingCount?: number } & Record<string, unknown>)
            | ({ type: 'OFFLINE_QUEUE_REPLAYED' } & OfflineQueueReplayResult)
            | { type: 'DROPPED_ACTION_DISMISSED'; id?: number }
            | { type: 'DROPPED_ACTIONS_CLEARED' }
            | null;
          if (!data || typeof data !== 'object') {
            return;
          }

          if (data.type === 'OFFLINE_QUEUE_UPDATED' && typeof data.pendingCount === 'number') {
            this.pendingCountSignal.set(data.pendingCount);
          } else if (data.type === 'OFFLINE_QUEUE_REPLAYED') {
            const dropped = data.dropped ?? [];
            this.pendingCountSignal.set(data.pendingCount ?? 0);
            this.syncingSignal.set(false);
            void this.recordDroppedActions(dropped);
            this.replayedSubject.next({
              replayed: data.replayed ?? [],
              dropped,
              pendingCount: data.pendingCount ?? 0,
            });
          } else if (data.type === 'DROPPED_ACTION_DISMISSED' && data.id !== undefined) {
            this.droppedActionsSignal.update((items) =>
              items.filter((item) => item.id !== data.id)
            );
          } else if (data.type === 'DROPPED_ACTIONS_CLEARED') {
            this.droppedActionsSignal.set([]);
          }
        });
      }

      void this.initializeQueueState();
    }
  }

  private async initializeQueueState(): Promise<void> {
    await this.refreshDroppedActions();
    const count = await this.refreshCount();
    if (count > 0 && this.isOnlineSignal()) {
      await this.flushQueue();
    }
  }

  isQueueableRequest(method: string, pathOrUrl: string): boolean {
    const upperMethod = String(method || '').toUpperCase();
    if (!WRITE_METHODS.has(upperMethod)) {
      return false;
    }

    let pathname = pathOrUrl;
    try {
      if (pathOrUrl.startsWith('http://') || pathOrUrl.startsWith('https://')) {
        pathname = new URL(pathOrUrl).pathname;
      }
    } catch {
      pathname = pathOrUrl;
    }

    if (!pathname.startsWith('/api/')) {
      return false;
    }

    return !EXCLUDED_QUEUE_PREFIXES.some((prefix) => pathname.startsWith(prefix));
  }

  private hasIndexedDb(): boolean {
    return typeof indexedDB !== 'undefined' && indexedDB !== null;
  }

  private openDb(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(OFFLINE_DB_NAME, OFFLINE_DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(MUTATION_STORE)) {
          const store = db.createObjectStore(MUTATION_STORE, {
            keyPath: 'id',
            autoIncrement: true,
          });
          store.createIndex('by_createdAt', 'createdAt', { unique: false });
        }
        if (!db.objectStoreNames.contains(DROPPED_STORE)) {
          const droppedStore = db.createObjectStore(DROPPED_STORE, {
            keyPath: 'id',
            autoIncrement: true,
          });
          droppedStore.createIndex('by_droppedAt', 'droppedAt', { unique: false });
        }
        if (!db.objectStoreNames.contains(PUSH_STATE_STORE)) {
          db.createObjectStore(PUSH_STATE_STORE, { keyPath: 'key' });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async enqueue(
    method: 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    body: unknown = null,
    headers: Record<string, string> = {}
  ): Promise<QueuedMutationResponse> {
    const record: QueuedMutation = {
      url,
      method,
      body: method === 'DELETE' ? null : body,
      headers:
        method !== 'DELETE' && !headers['Content-Type']
          ? { 'Content-Type': 'application/json', ...headers }
          : { ...headers },
      createdAt: Date.now(),
      retries: 0,
    };

    const queueId = await this.addRecord(record);
    await this.refreshCount();
    await this.registerBackgroundSync();

    return {
      ok: true,
      queued: true,
      queueId,
      message:
        'You appear to be offline. This action was saved and will sync automatically when connectivity returns.',
    };
  }

  // Run one IndexedDB request against a specific store and close the DB
  private async runStoreRequest<T>(
    storeName: string,
    mode: IDBTransactionMode,
    makeRequest: (store: IDBObjectStore) => IDBRequest<T>
  ): Promise<T> {
    const db = await this.openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, mode);
      const req = makeRequest(tx.objectStore(storeName));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
      tx.oncomplete = () => db.close();
    });
  }

  private async runMutationRequest<T>(
    mode: IDBTransactionMode,
    makeRequest: (store: IDBObjectStore) => IDBRequest<T>
  ): Promise<T> {
    return this.runStoreRequest<T>(MUTATION_STORE, mode, makeRequest);
  }

  private async runDroppedRequest<T>(
    mode: IDBTransactionMode,
    makeRequest: (store: IDBObjectStore) => IDBRequest<T>
  ): Promise<T> {
    return this.runStoreRequest<T>(DROPPED_STORE, mode, makeRequest);
  }

  async listQueued(): Promise<QueuedMutation[]> {
    if (!this.hasIndexedDb()) {
      return [...this.memoryFallback];
    }

    const result = await this.runMutationRequest('readonly', (store) => store.getAll());
    const items = Array.isArray(result) ? (result as QueuedMutation[]) : [];
    items.sort((a, b) => (a.id ?? 0) - (b.id ?? 0));
    return items;
  }

  async listDroppedActions(): Promise<DroppedMutationItem[]> {
    if (!this.hasIndexedDb()) {
      return [...this.memoryDroppedFallback];
    }

    try {
      const result = await this.runDroppedRequest('readonly', (store) => store.getAll());
      const items = Array.isArray(result) ? (result as DroppedMutationItem[]) : [];
      items.sort((a, b) => (b.droppedAt ?? 0) - (a.droppedAt ?? 0));
      return items;
    } catch {
      return [...this.memoryDroppedFallback];
    }
  }

  async refreshDroppedActions(): Promise<DroppedMutationItem[]> {
    const items = await this.listDroppedActions();
    this.droppedActionsSignal.set(items);
    return items;
  }

  async refreshCount(): Promise<number> {
    try {
      const items = await this.listQueued();
      this.pendingCountSignal.set(items.length);
      return items.length;
    } catch {
      return this.pendingCountSignal();
    }
  }

  async clearQueue(): Promise<void> {
    if (!this.hasIndexedDb()) {
      this.memoryFallback = [];
      this.pendingCountSignal.set(0);
      return;
    }

    await this.runMutationRequest('readwrite', (store) => store.clear());
    this.pendingCountSignal.set(0);
  }

  async clearDroppedActions(): Promise<void> {
    if (!this.hasIndexedDb()) {
      this.memoryDroppedFallback = [];
      this.droppedActionsSignal.set([]);
      return;
    }

    try {
      await this.runDroppedRequest('readwrite', (store) => store.clear());
    } catch {
      // Ignore
    }
    this.droppedActionsSignal.set([]);
  }

  async registerBackgroundSync(): Promise<boolean> {
    if (
      typeof navigator === 'undefined' ||
      !('serviceWorker' in navigator) ||
      !navigator.serviceWorker ||
      typeof navigator.serviceWorker.getRegistration !== 'function'
    ) {
      return false;
    }

    try {
      const registration = (await navigator.serviceWorker.getRegistration()) as
        | ServiceWorkerRegistrationWithSync
        | undefined;
      if (registration && registration.sync && typeof registration.sync.register === 'function') {
        await registration.sync.register(OFFLINE_SYNC_TAG);
        return true;
      }
    } catch {
      // Background Sync unavailable or denied; online event listener handles replay
    }
    return false;
  }

  // Replay queued mutations via active Service Worker (to prevent races with Background Sync)
  // or directly from IndexedDB when no Service Worker controller is active.
  async flushQueue(): Promise<OfflineQueueReplayResult> {
    if (this.activeFlushPromise) {
      this.queuedFlushPending = true;
      return this.activeFlushPromise;
    }

    this.syncingSignal.set(true);
    this.activeFlushPromise = (async () => {
      let finalResult: OfflineQueueReplayResult = { replayed: [], dropped: [], pendingCount: 0 };
      do {
        this.queuedFlushPending = false;
        const swResult = await this.tryFlushViaServiceWorker();
        if (swResult) {
          this.pendingCountSignal.set(swResult.pendingCount);
          await this.recordDroppedActions(swResult.dropped);
          finalResult = swResult;
        } else {
          finalResult = await this.flushQueueDirectly();
        }
      } while (this.queuedFlushPending && this.isOnlineSignal() && this.pendingCountSignal() > 0);

      return finalResult;
    })().finally(() => {
      this.syncingSignal.set(false);
      this.activeFlushPromise = null;
      this.queuedFlushPending = false;
    });

    return this.activeFlushPromise;
  }

  private tryFlushViaServiceWorker(): Promise<OfflineQueueReplayResult | null> {
    if (
      typeof navigator === 'undefined' ||
      !('serviceWorker' in navigator) ||
      !navigator.serviceWorker?.controller ||
      typeof MessageChannel === 'undefined'
    ) {
      return Promise.resolve(null);
    }

    const controller = navigator.serviceWorker.controller;
    return new Promise((resolve) => {
      // One-time MessageChannel lets the service worker reply directly to this call
      const channel = new MessageChannel();
      const timeoutId = setTimeout(() => resolve(null), 5000);

      channel.port1.onmessage = (event: MessageEvent) => {
        clearTimeout(timeoutId);
        const payload = event.data as { ok?: boolean; result?: OfflineQueueReplayResult } | null;
        if (payload?.ok && payload.result) {
          resolve(payload.result);
        } else {
          resolve(null);
        }
      };

      try {
        controller.postMessage({ type: 'FLUSH_OFFLINE_QUEUE' }, [channel.port2]);
      } catch {
        clearTimeout(timeoutId);
        resolve(null);
      }
    });
  }

  async flushQueueDirectly(): Promise<OfflineQueueReplayResult> {
    const items = await this.listQueued();
    const replayed: ReplayedMutationItem[] = [];
    const dropped: DroppedMutationItem[] = [];

    for (const item of items) {
      const headers: Record<string, string> = { ...(item.headers || {}) };
      const init: RequestInit = {
        method: item.method,
        credentials: 'include',
        headers,
      };
      if (item.body !== null && item.body !== undefined && item.method !== 'DELETE') {
        if (!headers['Content-Type'] && !headers['content-type']) {
          headers['Content-Type'] = 'application/json';
        }
        init.body = typeof item.body === 'string' ? item.body : JSON.stringify(item.body);
      }

      try {
        const res = await fetch(item.url, init);
        if (res.ok) {
          let responseBody: unknown = null;
          try {
            responseBody = await res.clone().json();
          } catch {
            responseBody = null;
          }
          if (item.id !== undefined) {
            await this.deleteRecord(item.id);
          }
          replayed.push({
            id: item.id,
            url: item.url,
            method: item.method,
            status: res.status,
            responseBody,
          });
          continue;
        }

        const responseBody = await readResponseBody(res);
        if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) {
          if (item.id !== undefined) {
            await this.deleteRecord(item.id);
          }
          const droppedItem: DroppedMutationItem = {
            id: item.id,
            url: item.url,
            method: item.method,
            status: res.status,
            body: item.body,
            headers,
            responseBody,
            retries: item.retries || 0,
            droppedAt: Date.now(),
          };
          dropped.push(droppedItem);
          continue;
        }

        const nextRetries = (item.retries || 0) + 1;
        if (nextRetries >= MAX_RETRIES) {
          if (item.id !== undefined) {
            await this.deleteRecord(item.id);
          }
          const droppedItem: DroppedMutationItem = {
            id: item.id,
            url: item.url,
            method: item.method,
            status: res.status,
            body: item.body,
            headers,
            responseBody,
            retries: nextRetries,
            droppedAt: Date.now(),
          };
          dropped.push(droppedItem);
        } else {
          await this.updateRecord({ ...item, retries: nextRetries });
          break;
        }
      } catch {
        // Still offline; preserve queue order for next reconnect
        break;
      }
    }

    const pendingCount = await this.refreshCount();
    const result: OfflineQueueReplayResult = { replayed, dropped, pendingCount };
    await this.recordDroppedActions(dropped);
    if (replayed.length > 0 || dropped.length > 0) {
      this.replayedSubject.next(result);
    }
    return result;
  }

  droppedActionKey(item: DroppedMutationItem): string {
    if (item.id !== undefined) {
      return `id:${item.id}`;
    }
    return `${item.method}:${item.url}:${item.status}:${item.droppedAt ?? 'unknown'}`;
  }

  recordDroppedActions(items: DroppedMutationItem[]): void {
    if (items.length === 0) {
      return;
    }

    for (const item of items) {
      if (this.hasIndexedDb()) {
        void this.runDroppedRequest('readwrite', (store) => store.put(item)).catch(() => {
          // Ignore storage error
        });
      } else {
        const key = this.droppedActionKey(item);
        const idx = this.memoryDroppedFallback.findIndex(
          (existing) => this.droppedActionKey(existing) === key
        );
        if (idx >= 0) {
          this.memoryDroppedFallback[idx] = item;
        } else {
          this.memoryDroppedFallback.push(item);
        }
      }
    }

    const merged = [...this.droppedActionsSignal()];
    for (const item of items) {
      const key = this.droppedActionKey(item);
      const existingIndex = merged.findIndex((existing) => this.droppedActionKey(existing) === key);
      if (existingIndex >= 0) {
        merged[existingIndex] = item;
      } else {
        merged.push(item);
      }
    }
    this.droppedActionsSignal.set(merged);
  }

  async dismissDroppedAction(item: DroppedMutationItem): Promise<void> {
    const key = this.droppedActionKey(item);
    if (item.id !== undefined) {
      if (this.hasIndexedDb()) {
        try {
          await this.runDroppedRequest('readwrite', (store) => store.delete(item.id!));
        } catch {
          // Ignore
        }
      }
      this.memoryDroppedFallback = this.memoryDroppedFallback.filter((i) => i.id !== item.id);
      if (
        typeof navigator !== 'undefined' &&
        'serviceWorker' in navigator &&
        navigator.serviceWorker?.controller
      ) {
        navigator.serviceWorker.controller.postMessage({
          type: 'DISMISS_DROPPED_ACTION',
          id: item.id,
        });
      }
    }

    this.droppedActionsSignal.update((items) =>
      items.filter((existing) => this.droppedActionKey(existing) !== key)
    );
  }

  // Re-queue a rejected mutation with its original payload and replay it when online
  async retryDroppedAction(item: DroppedMutationItem): Promise<void> {
    const method = item.method.toUpperCase() as QueuedMutation['method'];
    if (!WRITE_METHODS.has(method)) {
      await this.dismissDroppedAction(item);
      return;
    }

    await this.enqueue(method, item.url, item.body ?? null, item.headers ?? {});
    await this.dismissDroppedAction(item);

    if (this.isOnlineSignal()) {
      await this.flushQueue();
    }
  }

  private async addRecord(record: QueuedMutation): Promise<number> {
    if (!this.hasIndexedDb()) {
      const id = this.memoryIdSeq++;
      this.memoryFallback.push({ ...record, id });
      return id;
    }

    const key = await this.runMutationRequest('readwrite', (store) => store.add(record));
    return Number(key);
  }

  private async updateRecord(record: QueuedMutation): Promise<void> {
    if (!this.hasIndexedDb()) {
      this.memoryFallback = this.memoryFallback.map((item) =>
        item.id === record.id ? record : item
      );
      return;
    }

    await this.runMutationRequest('readwrite', (store) => store.put(record));
  }

  private async deleteRecord(id: number): Promise<void> {
    if (!this.hasIndexedDb()) {
      this.memoryFallback = this.memoryFallback.filter((item) => item.id !== id);
      return;
    }

    await this.runMutationRequest('readwrite', (store) => store.delete(id));
  }
}
