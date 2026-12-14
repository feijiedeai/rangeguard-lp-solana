"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ConnectionProvider, useWallet, WalletProvider } from "@solana/wallet-adapter-react";
import { WalletModalProvider } from "@solana/wallet-adapter-react-ui";
import { Keypair, LAMPORTS_PER_SOL, PublicKey } from "@solana/web3.js";
import bs58 from "bs58";
import {
  FallbackConnection,
  getSharedDevnetRpc,
  RpcNodeStatus,
  SlotTelemetry,
} from "@/lib/solana-rpc";
import { parseSecretKeyInput } from "@/lib/solana-tx";
import { AnchoredMandateRecord } from "@/lib/rangeguard-types";

const BURNER_STORAGE_KEY = "rangeguard-lp-solana:judge-burner-secret";
const DEFAULT_EXPLORER_ADDRESS = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";

export interface AirdropState {
  status: "idle" | "requesting" | "funded" | "rate_limited" | "error";
  message: string | null;
  signature: string | null;
}

interface QuantTerminalContextValue {
  rpc: FallbackConnection;
  telemetry: SlotTelemetry | null;
  nodeStatuses: RpcNodeStatus[];
  telemetryError: string | null;
  isProbingTelemetry: boolean;
  refreshTelemetry: () => Promise<void>;

  burnerKeypair: Keypair | null;
  burnerMode: boolean;
  airdropState: AirdropState;
  hasPresetDemoKey: boolean;
  activateBurnerWallet: () => Promise<Keypair>;
  rotateBurnerWallet: () => Promise<Keypair>;
  loadPresetDemoKey: () => Promise<void>;
  importBurnerSecret: (secretInput: string) => Promise<void>;
  requestBurnerAirdrop: (targetKeypair?: Keypair) => Promise<void>;
  exitBurnerMode: () => void;

  activeSignerType: "extension" | "burner" | "none";
  activePublicKey: PublicKey | null;
  activeBalanceSol: number | null;
  isLoadingBalance: boolean;
  refreshBalance: () => Promise<void>;

  anchoredMandates: AnchoredMandateRecord[];
  recordAnchoredMandate: (record: AnchoredMandateRecord) => void;
  lastBroadcastSignature: string | null;
  explorerAddress: string;
  setExplorerAddress: (address: string) => void;
  explorerRefreshNonce: number;
  notifyTxBroadcast: (signature: string, signerAddress: string) => void;
}

const QuantTerminalContext = createContext<QuantTerminalContextValue | null>(null);

function QuantTerminalStateProvider({ children }: { children: React.ReactNode }) {
  const wallet = useWallet();
  const rpc = useMemo(() => getSharedDevnetRpc(), []);

  const [telemetry, setTelemetry] = useState<SlotTelemetry | null>(null);
  const [nodeStatuses, setNodeStatuses] = useState<RpcNodeStatus[]>(() => rpc.getNodeStatuses());
  const [telemetryError, setTelemetryError] = useState<string | null>(null);
  const [isProbingTelemetry, setIsProbingTelemetry] = useState<boolean>(true);

  const [burnerKeypair, setBurnerKeypair] = useState<Keypair | null>(null);
  const [burnerMode, setBurnerMode] = useState<boolean>(false);
  const [airdropState, setAirdropState] = useState<AirdropState>({
    status: "idle",
    message: null,
    signature: null,
  });

  const [activeBalanceSol, setActiveBalanceSol] = useState<number | null>(null);
  const [isLoadingBalance, setIsLoadingBalance] = useState<boolean>(false);

  const [anchoredMandates, setAnchoredMandates] = useState<AnchoredMandateRecord[]>([]);
  const [lastBroadcastSignature, setLastBroadcastSignature] = useState<string | null>(null);
  const [explorerAddress, setExplorerAddress] = useState<string>(DEFAULT_EXPLORER_ADDRESS);
  const [explorerRefreshNonce, setExplorerRefreshNonce] = useState<number>(0);

  const probeInFlightRef = useRef<boolean>(false);
  const hasPresetDemoKey = Boolean(process.env.NEXT_PUBLIC_DEVNET_DEMO_SECRET_KEY?.trim());

  const activeSignerType: "extension" | "burner" | "none" = useMemo(() => {
    if (burnerMode && burnerKeypair) return "burner";
    if (wallet.connected && wallet.publicKey) return "extension";
    return "none";
  }, [burnerMode, burnerKeypair, wallet.connected, wallet.publicKey]);

  const activePublicKey: PublicKey | null = useMemo(() => {
    if (activeSignerType === "burner" && burnerKeypair) return burnerKeypair.publicKey;
    if (activeSignerType === "extension" && wallet.publicKey) return wallet.publicKey;
    return null;
  }, [activeSignerType, burnerKeypair, wallet.publicKey]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const saved = window.sessionStorage.getItem(BURNER_STORAGE_KEY);
      if (saved) {
        const restored = parseSecretKeyInput(saved);
        setBurnerKeypair(restored);
      }
    } catch {
      window.sessionStorage.removeItem(BURNER_STORAGE_KEY);
    }
  }, []);

  const refreshTelemetry = useCallback(async () => {
    if (probeInFlightRef.current) return;
    probeInFlightRef.current = true;
    try {
      const sample = await rpc.probeSlotAndLatency("confirmed");
      setTelemetry(sample);
      setNodeStatuses(rpc.getNodeStatuses());
      setTelemetryError(null);
    } catch (error) {
      setNodeStatuses(rpc.getNodeStatuses());
      setTelemetryError(error instanceof Error ? error.message : "RPC telemetry probe failed");
    } finally {
      setIsProbingTelemetry(false);
      probeInFlightRef.current = false;
    }
  }, [rpc]);

  useEffect(() => {
    void refreshTelemetry();
    const intervalId = window.setInterval(() => {
      void refreshTelemetry();
    }, 5000);
    return () => window.clearInterval(intervalId);
  }, [refreshTelemetry]);

  const refreshBalance = useCallback(async () => {
    if (!activePublicKey) {
      setActiveBalanceSol(null);
      return;
    }
    setIsLoadingBalance(true);
    try {
      const lamports = await rpc.getBalance(activePublicKey, "confirmed");
      setActiveBalanceSol(lamports / LAMPORTS_PER_SOL);
      setNodeStatuses(rpc.getNodeStatuses());
    } catch {
      // Preserve last known balance during transient RPC blips
    } finally {
      setIsLoadingBalance(false);
    }
  }, [activePublicKey, rpc]);

  useEffect(() => {
    void refreshBalance();
  }, [refreshBalance]);

  const requestBurnerAirdrop = useCallback(
    async (targetKeypair?: Keypair) => {
      const kp = targetKeypair ?? burnerKeypair;
      if (!kp) return;

      setAirdropState({
        status: "requesting",
        message: "Requesting 1.0 Devnet SOL from Solana faucet…",
        signature: null,
      });

      try {
        const res = await fetch("/api/devnet-airdrop", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ address: kp.publicKey.toBase58(), sol: 1 }),
        });

        const payload = (await res.json()) as {
          ok: boolean;
          rateLimited?: boolean;
          signature?: string;
          balanceSol?: number;
          error?: string;
        };

        if (payload.ok && payload.signature) {
          setAirdropState({
            status: "funded",
            message: "Devnet airdrop confirmed (+1.0 SOL).",
            signature: payload.signature,
          });
          if (typeof payload.balanceSol === "number") {
            setActiveBalanceSol(payload.balanceSol);
          } else {
            const lamports = await rpc.getBalance(kp.publicKey, "confirmed").catch(() => 0);
            setActiveBalanceSol(lamports / LAMPORTS_PER_SOL);
          }
          setExplorerRefreshNonce((n) => n + 1);
          return;
        }

        if (payload.rateLimited) {
          setAirdropState({
            status: "rate_limited",
            message:
              "Public Devnet faucet throttled (429/410). Offline Ed25519 signing against live Devnet blockhash remains active.",
            signature: null,
          });
          return;
        }

        setAirdropState({
          status: "error",
          message: payload.error ?? "Devnet faucet unavailable; offline Ed25519 verification active.",
          signature: null,
        });
      } catch (error) {
        setAirdropState({
          status: "error",
          message: error instanceof Error ? error.message : "Network error requesting Devnet airdrop.",
          signature: null,
        });
      }
    },
    [burnerKeypair, rpc]
  );

  const persistKeypair = useCallback((kp: Keypair) => {
    if (typeof window !== "undefined") {
      window.sessionStorage.setItem(BURNER_STORAGE_KEY, bs58.encode(kp.secretKey));
    }
    setBurnerKeypair(kp);
    setBurnerMode(true);
  }, []);

  const activateBurnerWallet = useCallback(async (): Promise<Keypair> => {
    if (burnerKeypair) {
      setBurnerMode(true);
      const lamports = await rpc.getBalance(burnerKeypair.publicKey, "confirmed").catch(() => 0);
      setActiveBalanceSol(lamports / LAMPORTS_PER_SOL);
      if (lamports === 0 && airdropState.status === "idle") {
        void requestBurnerAirdrop(burnerKeypair);
      }
      return burnerKeypair;
    }

    const fresh = Keypair.generate();
    persistKeypair(fresh);
    setActiveBalanceSol(0);
    void requestBurnerAirdrop(fresh);
    return fresh;
  }, [airdropState.status, burnerKeypair, persistKeypair, requestBurnerAirdrop, rpc]);

  const rotateBurnerWallet = useCallback(async (): Promise<Keypair> => {
    const fresh = Keypair.generate();
    persistKeypair(fresh);
    setActiveBalanceSol(0);
    void requestBurnerAirdrop(fresh);
    return fresh;
  }, [persistKeypair, requestBurnerAirdrop]);

  const importBurnerSecret = useCallback(
    async (secretInput: string) => {
      const imported = parseSecretKeyInput(secretInput);
      persistKeypair(imported);
      setAirdropState({
        status: "idle",
        message: "Loaded Devnet test keypair into sessionStorage.",
        signature: null,
      });
      const lamports = await rpc.getBalance(imported.publicKey, "confirmed").catch(() => 0);
      setActiveBalanceSol(lamports / LAMPORTS_PER_SOL);
    },
    [persistKeypair, rpc]
  );

  const loadPresetDemoKey = useCallback(async () => {
    const preset = process.env.NEXT_PUBLIC_DEVNET_DEMO_SECRET_KEY?.trim();
    if (!preset) {
      throw new Error("NEXT_PUBLIC_DEVNET_DEMO_SECRET_KEY is not configured in .env.local.");
    }
    await importBurnerSecret(preset);
  }, [importBurnerSecret]);

  const exitBurnerMode = useCallback(() => {
    setBurnerMode(false);
  }, []);

  const recordAnchoredMandate = useCallback((record: AnchoredMandateRecord) => {
    setAnchoredMandates((prev) => [record, ...prev].slice(0, 6));
  }, []);

  const notifyTxBroadcast = useCallback((signature: string, signerAddress: string) => {
    setLastBroadcastSignature(signature);
    setExplorerAddress(signerAddress);
    setExplorerRefreshNonce((n) => n + 1);
  }, []);

  const value = useMemo<QuantTerminalContextValue>(
    () => ({
      rpc,
      telemetry,
      nodeStatuses,
      telemetryError,
      isProbingTelemetry,
      refreshTelemetry,
      burnerKeypair,
      burnerMode,
      airdropState,
      hasPresetDemoKey,
      activateBurnerWallet,
      rotateBurnerWallet,
      loadPresetDemoKey,
      importBurnerSecret,
      requestBurnerAirdrop,
      exitBurnerMode,
      activeSignerType,
      activePublicKey,
      activeBalanceSol,
      isLoadingBalance,
      refreshBalance,
      anchoredMandates,
      recordAnchoredMandate,
      lastBroadcastSignature,
      explorerAddress,
      setExplorerAddress,
      explorerRefreshNonce,
      notifyTxBroadcast,
    }),
    [
      rpc,
      telemetry,
      nodeStatuses,
      telemetryError,
      isProbingTelemetry,
      refreshTelemetry,
      burnerKeypair,
      burnerMode,
      airdropState,
      hasPresetDemoKey,
      activateBurnerWallet,
      rotateBurnerWallet,
      loadPresetDemoKey,
      importBurnerSecret,
      requestBurnerAirdrop,
      exitBurnerMode,
      activeSignerType,
      activePublicKey,
      activeBalanceSol,
      isLoadingBalance,
      refreshBalance,
      anchoredMandates,
      recordAnchoredMandate,
      lastBroadcastSignature,
      explorerAddress,
      explorerRefreshNonce,
      notifyTxBroadcast,
    ]
  );

  return <QuantTerminalContext.Provider value={value}>{children}</QuantTerminalContext.Provider>;
}

export function useQuantTerminal(): QuantTerminalContextValue {
  const ctx = useContext(QuantTerminalContext);
  if (!ctx) {
    throw new Error("useQuantTerminal must be used inside SolanaProviders");
  }
  return ctx;
}

export function SolanaProviders({ children }: { children: React.ReactNode }) {
  const rpc = useMemo(() => getSharedDevnetRpc(), []);
  const endpoint = rpc.activeEndpoint;
  const wallets = useMemo(() => [], []);

  return (
    <ConnectionProvider
      endpoint={endpoint}
      config={{ commitment: "confirmed", disableRetryOnRateLimit: true }}
    >
      <WalletProvider wallets={wallets} autoConnect={false}>
        <WalletModalProvider>
          <QuantTerminalStateProvider>{children}</QuantTerminalStateProvider>
        </WalletModalProvider>
      </WalletProvider>
    </ConnectionProvider>
  );
}
