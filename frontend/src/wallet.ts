import { useCallback, useEffect, useState } from "react";
import { BrowserWallet } from "@meshsdk/core";

import { NETWORK_ID } from "./config.js";

export type InstalledWallet = { id: string; name: string; icon: string };

const LAST_WALLET_KEY = "trickle.lastWalletId";

export type WalletState = {
  installed: InstalledWallet[];
  wallet: BrowserWallet | undefined;
  address: string | undefined;
  networkOk: boolean | undefined;
  connecting: boolean;
  error: string | undefined;
  connect: (walletId: string) => Promise<void>;
  disconnect: () => void;
};

/** CIP-30 wallet connect, using Mesh's `BrowserWallet` directly — no extra beta package needed. */
export function useWallet(): WalletState {
  const [installed, setInstalled] = useState<InstalledWallet[]>([]);
  const [wallet, setWallet] = useState<BrowserWallet>();
  const [address, setAddress] = useState<string>();
  const [networkOk, setNetworkOk] = useState<boolean>();
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string>();

  const connect = useCallback(async (walletId: string) => {
    setConnecting(true);
    setError(undefined);
    try {
      const w = await BrowserWallet.enable(walletId);
      const [changeAddress, networkId] = await Promise.all([
        w.getChangeAddress(),
        w.getNetworkId(),
      ]);
      setWallet(w);
      setAddress(changeAddress);
      setNetworkOk(networkId === NETWORK_ID);
      localStorage.setItem(LAST_WALLET_KEY, walletId);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not connect to that wallet.");
      localStorage.removeItem(LAST_WALLET_KEY);
    } finally {
      setConnecting(false);
    }
  }, []);

  useEffect(() => {
    const list = BrowserWallet.getInstalledWallets();
    setInstalled(list);

    // Re-enabling a CIP-30 wallet after the page already has permission is
    // silent (no extension popup) — so reconnect automatically on load
    // instead of making every reload ask again.
    const lastWalletId = localStorage.getItem(LAST_WALLET_KEY);
    if (lastWalletId && list.some((w) => w.id === lastWalletId)) {
      void connect(lastWalletId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const disconnect = useCallback(() => {
    setWallet(undefined);
    setAddress(undefined);
    setNetworkOk(undefined);
    localStorage.removeItem(LAST_WALLET_KEY);
  }, []);

  return { installed, wallet, address, networkOk, connecting, error, connect, disconnect };
}
