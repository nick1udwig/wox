import type { FastifyBaseLogger } from "fastify";
import { DomainStore } from "../domain/store";
import type { GatewayProvider } from "../x/gateway";
import { SyncService } from "./sync-service";

export class ActivityWorker {
  private stopped = true;
  private reconciliationTimer: NodeJS.Timeout | null = null;
  private backoffTimer: NodeJS.Timeout | null = null;
  private finishBackoff: (() => void) | null = null;
  private streamTask: Promise<void> | null = null;
  private streamAbort: AbortController | null = null;

  constructor(
    private readonly store: DomainStore,
    private readonly gateways: GatewayProvider,
    private readonly sync: SyncService,
    private readonly log: FastifyBaseLogger,
  ) {}

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    void this.sync.run().catch((error: unknown) => {
      if (!this.stopped) this.log.warn({ err: this.safeError(error), subsystem: "sync" }, "initial interaction sync failed");
    });
    this.scheduleReconciliation();
    this.streamTask = this.streamLoop();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.reconciliationTimer) clearTimeout(this.reconciliationTimer);
    this.reconciliationTimer = null;
    if (this.backoffTimer) clearTimeout(this.backoffTimer);
    this.backoffTimer = null;
    this.finishBackoff?.();
    this.finishBackoff = null;
    this.sync.cancel();
    this.streamAbort?.abort();
    this.streamAbort = null;
    this.store.setSyncState({ streamConnected: false });
    await Promise.race([this.streamTask ?? Promise.resolve(), new Promise<void>((resolve) => setTimeout(resolve, 250))]);
    await this.sync.waitForIdle();
  }

  private scheduleReconciliation(): void {
    if (this.stopped) return;
    const interval = this.store.getSettings().syncIntervalMinutes * 60_000;
    this.reconciliationTimer = setTimeout(() => {
      void this.sync
        .run()
        .catch((error: unknown) => {
          if (!this.stopped) this.log.warn({ err: this.safeError(error), subsystem: "sync" }, "periodic interaction sync failed");
        })
        .finally(() => this.scheduleReconciliation());
    }, interval);
    this.reconciliationTimer.unref();
  }

  private async streamLoop(): Promise<void> {
    let attempt = 0;
    while (!this.stopped) {
      try {
        const connected = this.store.connectedUser();
        if (!connected) return;
        const gateway = await this.gateways.getGateway();
        await gateway.ensureMentionSubscription(connected.id);
        this.store.setSyncState({ streamConnected: true });
        const connectedAt = Date.now();
        this.streamAbort = new AbortController();
        for await (const event of gateway.openActivityStream(this.streamAbort.signal)) {
          if (this.stopped) return;
          attempt = 0;
          this.sync.handleActivityEvent(event);
        }
        if (!this.stopped) {
          if (Date.now() - connectedAt > 60_000) attempt = 0;
          throw new Error("X activity stream ended");
        }
      } catch (error) {
        this.streamAbort = null;
        this.store.setSyncState({ streamConnected: false });
        if (this.stopped) return;
        attempt += 1;
        const delay = Math.min(60_000, 1_000 * 2 ** Math.min(attempt, 6));
        this.log.warn(
          { err: this.safeError(error), retryInMs: delay, subsystem: "activity-stream" },
          "activity stream disconnected",
        );
        await new Promise<void>((resolve) => {
          let settled = false;
          const finish = () => {
            if (settled) return;
            settled = true;
            this.backoffTimer = null;
            this.finishBackoff = null;
            resolve();
          };
          this.finishBackoff = finish;
          this.backoffTimer = setTimeout(finish, delay);
          this.backoffTimer.unref();
        });
        if (this.stopped) return;
        if (attempt >= 2) void this.sync.run().catch(() => undefined);
      }
    }
  }

  private safeError(error: unknown): { name: string; message: string } {
    return error instanceof Error ? { name: error.name, message: error.message } : { name: "Error", message: "Unknown error" };
  }
}
