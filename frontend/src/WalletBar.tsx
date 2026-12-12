import { useState } from "react";

import { NETWORK } from "./config.js";
import type { WalletState } from "./wallet.js";

function truncate(address: string): string {
  return `${address.slice(0, 12)}…${address.slice(-6)}`;
}

export function WalletBar({ wallet }: { wallet: WalletState }) {
  const [open, setOpen] = useState(false);

  if (wallet.address) {
    return (
      <div className="flex items-center gap-3">
        {wallet.networkOk === false && (
          <p className="rounded-[var(--radius-sm)] bg-danger px-3 py-1.5 text-sm text-white">
            Switch your wallet to {NETWORK}
          </p>
        )}
        <span className="font-mono text-sm text-text-muted" title={wallet.address}>
          {truncate(wallet.address)}
        </span>
        <button
          type="button"
          onClick={wallet.disconnect}
          className="cursor-pointer rounded-[var(--radius-sm)] border border-line px-3 py-1.5 text-sm font-medium transition-colors duration-150 hover:bg-bg"
        >
          Disconnect
        </button>
      </div>
    );
  }

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        disabled={wallet.connecting}
        aria-expanded={open}
        className="cursor-pointer rounded-[var(--radius-sm)] bg-accent px-4 py-2 text-sm font-medium text-white transition-colors duration-150 hover:bg-accent-strong disabled:cursor-default disabled:opacity-60"
      >
        {wallet.connecting ? "Connecting…" : "Connect wallet"}
      </button>
      {open && !wallet.connecting && (
        <div
          role="menu"
          className="absolute right-0 top-full z-10 mt-2 w-56 rounded-[var(--radius-md)] border border-line bg-surface p-1 shadow-sm"
        >
          {wallet.installed.length === 0 ? (
            <p className="px-3 py-2 text-sm text-text-muted">
              No CIP-30 wallet found. Install one (Eternl, Nami, Lace, ...) and reload.
            </p>
          ) : (
            wallet.installed.map((w) => (
              <button
                key={w.id}
                type="button"
                role="menuitem"
                onClick={() => {
                  setOpen(false);
                  void wallet.connect(w.id);
                }}
                className="flex w-full cursor-pointer items-center gap-2 rounded-[var(--radius-sm)] px-3 py-2 text-left text-sm transition-colors duration-150 hover:bg-bg"
              >
                {w.icon && <img src={w.icon} alt="" width={18} height={18} />}
                {w.name}
              </button>
            ))
          )}
        </div>
      )}
      {wallet.error && (
        <p className="absolute right-0 top-full mt-2 w-64 rounded-[var(--radius-sm)] bg-danger px-3 py-2 text-sm text-white">
          {wallet.error}
        </p>
      )}
    </div>
  );
}
