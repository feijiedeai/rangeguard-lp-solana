import {
  BlockheightBasedTransactionConfirmationStrategy,
  Commitment,
  ConfirmedSignatureInfo,
  Connection,
  PublicKey,
  RpcResponseAndContext,
  SendOptions,
  SignatureResult,
} from "@solana/web3.js";

export const DEFAULT_DEVNET_RPC_POOL: readonly string[] = [
  "https://api.devnet.solana.com",
  "https://rpc.ankr.com/solana_devnet",
];

export type RpcNodeHealth = "standby" | "healthy" | "degraded" | "rate-limited";

export interface RpcNodeStatus {
  endpoint: string;
  label: string;
  health: RpcNodeHealth;
  lastLatencyMs: number | null;
  lastError: string | null;
  isActive: boolean;
}

export interface SlotTelemetry {
  slot: number;
  latencyMs: number;
  endpoint: string;
  endpointLabel: string;
  failoverCount: number;
  timestamp: number;
}

export interface FallbackConnectionOptions {
  endpoints?: string[];
  commitment?: Commitment;
  maxRetries?: number;
  baseBackoffMs?: number;
  timeoutMs?: number;
}

function resolveRpcPool(customEndpoints?: string[]): string[] {
  const candidates: string[] = [];

  if (customEndpoints && customEndpoints.length > 0) {
    candidates.push(...customEndpoints);
  } else {
    const primaryEnv = process.env.NEXT_PUBLIC_SOLANA_RPC_URL?.trim();
    if (primaryEnv) {
      candidates.push(primaryEnv);
    }

    const extraEnv = process.env.NEXT_PUBLIC_SOLANA_FALLBACK_RPCS?.trim();
    if (extraEnv) {
      for (const item of extraEnv.split(",")) {
        const trimmed = item.trim();
        if (trimmed) candidates.push(trimmed);
      }
    }

    candidates.push(...DEFAULT_DEVNET_RPC_POOL);
  }

  const seen = new Set<string>();
  const deduped: string[] = [];
  for (const url of candidates) {
    const normalized = url.replace(/\/+$/, "");
    if (normalized && !seen.has(normalized)) {
      seen.add(normalized);
      deduped.push(normalized);
    }
  }

  return deduped.length > 0 ? deduped : [...DEFAULT_DEVNET_RPC_POOL];
}

export function formatEndpointLabel(endpoint: string): string {
  try {
    const parsed = new URL(endpoint);
    if (parsed.hostname.includes("helius")) return "Helius Devnet";
    if (parsed.hostname.includes("triton") || parsed.hostname.includes("rpcpool")) {
      return "Triton Devnet";
    }
    if (parsed.hostname.includes("ankr")) return "Ankr Devnet";
    if (parsed.hostname === "api.devnet.solana.com") return "Solana Devnet";
    return parsed.hostname;
  } catch {
    return endpoint;
  }
}

function isRetriableRpcError(error: unknown): boolean {
  const message = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
  const name = error instanceof Error ? error.name.toLowerCase() : "";
  return (
    name.includes("structerror") ||
    message.includes("structerror") ||
    message.includes("expected the value to satisfy") ||
    message.includes("429") ||
    message.includes("too many requests") ||
    message.includes("rate limit") ||
    message.includes("timeout") ||
    message.includes("timed out") ||
    message.includes("abort") ||
    message.includes("fetch failed") ||
    message.includes("network") ||
    message.includes("econnreset") ||
    message.includes("econnrefused") ||
    message.includes("502") ||
    message.includes("503") ||
    message.includes("504") ||
    message.includes("403") ||
    message.includes("401") ||
    message.includes("unauthorized")
  );
}

function isRateLimitError(error: unknown): boolean {
  const message = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
  return message.includes("429") || message.includes("too many requests") || message.includes("rate limit");
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, endpoint: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`RPC request timed out after ${timeoutMs}ms (${formatEndpointLabel(endpoint)})`));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Multi-endpoint Solana Devnet Connection wrapper with automatic timeout guards,
 * 429/error detection, 3x exponential backoff retries, and seamless node failover.
 */
export class FallbackConnection {
  readonly endpoints: readonly string[];
  readonly commitment: Commitment;
  readonly maxRetries: number;
  readonly baseBackoffMs: number;
  readonly timeoutMs: number;

  private connections: Connection[];
  private currentIndex = 0;
  private failovers = 0;
  private nodeStates: Map<
    string,
    { health: RpcNodeHealth; lastLatencyMs: number | null; lastError: string | null }
  >;

  constructor(options: FallbackConnectionOptions = {}) {
    this.endpoints = resolveRpcPool(options.endpoints);
    this.commitment = options.commitment ?? "confirmed";
    this.maxRetries = options.maxRetries ?? 3;
    this.baseBackoffMs = options.baseBackoffMs ?? 350;
    this.timeoutMs = options.timeoutMs ?? 8000;

    this.connections = this.endpoints.map(
      (endpoint) =>
        new Connection(endpoint, {
          commitment: this.commitment,
          disableRetryOnRateLimit: true,
        })
    );

    this.nodeStates = new Map(
      this.endpoints.map((endpoint) => [
        endpoint,
        { health: "standby" as RpcNodeHealth, lastLatencyMs: null, lastError: null },
      ])
    );
  }

  get activeIndex(): number {
    return this.currentIndex;
  }

  get activeEndpoint(): string {
    return this.endpoints[this.currentIndex];
  }

  get activeEndpointLabel(): string {
    return formatEndpointLabel(this.activeEndpoint);
  }

  get failoverCount(): number {
    return this.failovers;
  }

  getActiveConnection(): Connection {
    return this.connections[this.currentIndex];
  }

  getNodeStatuses(): RpcNodeStatus[] {
    return this.endpoints.map((endpoint, index) => {
      const state = this.nodeStates.get(endpoint) ?? {
        health: "standby" as RpcNodeHealth,
        lastLatencyMs: null,
        lastError: null,
      };
      return {
        endpoint,
        label: formatEndpointLabel(endpoint),
        health: state.health,
        lastLatencyMs: state.lastLatencyMs,
        lastError: state.lastError,
        isActive: index === this.currentIndex,
      };
    });
  }

  async execute<T>(
    operation: (connection: Connection, endpoint: string) => Promise<T>,
    overrides?: { maxRetries?: number; timeoutMs?: number }
  ): Promise<T> {
    const retries = overrides?.maxRetries ?? this.maxRetries;
    const timeoutMs = overrides?.timeoutMs ?? this.timeoutMs;
    let lastError: unknown = new Error("No Solana RPC endpoints available");

    for (let attempt = 0; attempt < retries; attempt++) {
      const endpoint = this.endpoints[this.currentIndex];
      const connection = this.connections[this.currentIndex];
      const startedAt = performance.now();

      try {
        const result = await withTimeout(operation(connection, endpoint), timeoutMs, endpoint);
        const elapsedMs = Math.max(1, Math.round(performance.now() - startedAt));
        this.nodeStates.set(endpoint, {
          health: "healthy",
          lastLatencyMs: elapsedMs,
          lastError: null,
        });
        return result;
      } catch (error) {
        lastError = error;
        const message = error instanceof Error ? error.message : String(error);
        const rateLimited = isRateLimitError(error);

        this.nodeStates.set(endpoint, {
          health: rateLimited ? "rate-limited" : "degraded",
          lastLatencyMs: null,
          lastError: message,
        });

        const hasMoreAttempts = attempt < retries - 1;
        if (!hasMoreAttempts || !isRetriableRpcError(error)) {
          throw error;
        }

        if (this.endpoints.length > 1) {
          this.currentIndex = (this.currentIndex + 1) % this.endpoints.length;
          this.failovers += 1;
        }

        const backoffMs = this.baseBackoffMs * Math.pow(2, attempt);
        await sleep(backoffMs);
      }
    }

    throw lastError;
  }

  async probeSlotAndLatency(commitment: Commitment = this.commitment): Promise<SlotTelemetry> {
    const startedAt = performance.now();
    const slot = await this.execute((conn) => conn.getSlot(commitment));
    const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));

    return {
      slot,
      latencyMs,
      endpoint: this.activeEndpoint,
      endpointLabel: this.activeEndpointLabel,
      failoverCount: this.failoverCount,
      timestamp: Date.now(),
    };
  }

  async getSlot(commitment: Commitment = this.commitment): Promise<number> {
    return this.execute((conn) => conn.getSlot(commitment));
  }

  async getLatestBlockhash(commitment: Commitment = this.commitment) {
    return this.execute((conn) => conn.getLatestBlockhash(commitment));
  }

  async getBalance(publicKey: PublicKey, commitment: Commitment = this.commitment): Promise<number> {
    return this.execute((conn) => conn.getBalance(publicKey, commitment));
  }

  async getSignaturesForAddress(
    address: PublicKey,
    limit = 5
  ): Promise<ConfirmedSignatureInfo[]> {
    return this.execute((conn) => conn.getSignaturesForAddress(address, { limit }));
  }

  async requestAirdrop(publicKey: PublicKey, lamports: number): Promise<string> {
    return this.execute((conn) => conn.requestAirdrop(publicKey, lamports), {
      maxRetries: 2,
      timeoutMs: 12000,
    });
  }

  async sendRawTransaction(
    rawTransaction: Buffer | Uint8Array | Array<number>,
    options?: SendOptions
  ): Promise<string> {
    return this.execute((conn) => conn.sendRawTransaction(rawTransaction, options), {
      maxRetries: 2,
      timeoutMs: 12000,
    });
  }

  async confirmTransaction(
    strategy: BlockheightBasedTransactionConfirmationStrategy,
    commitment: Commitment = this.commitment
  ): Promise<RpcResponseAndContext<SignatureResult>> {
    return this.execute((conn) => conn.confirmTransaction(strategy, commitment), {
      maxRetries: 2,
      timeoutMs: 30000,
    });
  }
}

let sharedClientInstance: FallbackConnection | null = null;

export function getSharedDevnetRpc(): FallbackConnection {
  if (!sharedClientInstance) {
    sharedClientInstance = new FallbackConnection();
  }
  return sharedClientInstance;
}
