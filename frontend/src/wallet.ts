import { useCallback, useEffect, useState } from "react";
import { BrowserWallet } from "@meshsdk/core";

import { NETWORK_ID } from "./config.js";

export type InstalledWallet = { id: string; name: string; icon: string };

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

  useEffect(() => {
    setInstalled(BrowserWallet.getInstalledWallets());
  }, []);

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
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not connect to that wallet.");
    } finally {
      setConnecting(false);
    }
  }, []);

  const disconnect = useCallback(() => {
    setWallet(undefined);
    setAddress(undefined);
    setNetworkOk(undefined);
  }, []);

  return { installed, wallet, address, networkOk, connecting, error, connect, disconnect };
}
