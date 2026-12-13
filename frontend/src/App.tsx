import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { createAppProvider, koiosBaseUrl, NETWORK_ID } from "./config.js";
import { prefetchWalletData } from "./queries.js";
import { ClaimScreen } from "./screens/ClaimScreen.js";
import { CreateScreen } from "./screens/CreateScreen.js";
import { MyStreamsScreen } from "./screens/MyStreamsScreen.js";
import { WalletBar } from "./WalletBar.js";
import { useWallet } from "./wallet.js";

type Tab = "claim" | "create" | "mine";

const TABS: { id: Tab; label: string }[] = [
  { id: "claim", label: "Claim" },
  { id: "create", label: "Create" },
  { id: "mine", label: "My streams" },
];

export default function App() {
  const [tab, setTab] = useState<Tab>("claim");
  const wallet = useWallet();
  const queryClient = useQueryClient();

  // Pull everything this wallet needs the moment it connects — not lazily,
  // only once a given tab happens to mount — so switching tabs afterward
  // shows data immediately. Both list queries' own `refetchInterval` keeps
  // things live from here on; this just gets the first round going early.
  useEffect(() => {
    if (!wallet.wallet || !wallet.address) return;
    const base = koiosBaseUrl();
    void prefetchWalletData(queryClient, createAppProvider(), wallet.wallet, wallet.address, base, NETWORK_ID);
  }, [wallet.wallet, wallet.address, queryClient]);

  return (
    <div className="min-h-screen">
      <header className="border-b border-line bg-surface">
        <div className="mx-auto flex max-w-[1440px] items-center justify-between gap-6 px-6 py-5">
          <div className="flex items-baseline gap-3">
            <h1 className="font-display text-3xl font-medium">Trickle</h1>
            <p className="hidden text-sm text-text-muted sm:block">
              streams you can trade
            </p>
          </div>
          <WalletBar wallet={wallet} />
        </div>
        <nav aria-label="Trickle sections" className="mx-auto max-w-[1440px] px-6">
          <ul className="flex gap-1">
            {TABS.map((t) => (
              <li key={t.id}>
                <button
                  type="button"
                  aria-current={tab === t.id ? "page" : undefined}
                  onClick={() => setTab(t.id)}
                  className={`cursor-pointer rounded-t-[var(--radius-sm)] px-4 py-3 text-sm font-medium transition-colors duration-150 ${
                    tab === t.id
                      ? "border-b-2 border-accent text-text"
                      : "border-b-2 border-transparent text-text-muted hover:text-text"
                  }`}
                >
                  {t.label}
                </button>
              </li>
            ))}
          </ul>
        </nav>
      </header>

      <main className="mx-auto max-w-[1440px] px-6 py-10">
        {tab === "claim" && <ClaimScreen wallet={wallet} />}
        {tab === "create" && <CreateScreen wallet={wallet} onViewMyStreams={() => setTab("mine")} />}
        {tab === "mine" && <MyStreamsScreen wallet={wallet} />}
      </main>

      <footer className="mx-auto max-w-[1440px] px-6 py-10 text-sm text-text-muted">
        <p>
          Trickle vests tokens linearly to whoever holds a stream&rsquo;s receipt. Built on
          Cardano with Aiken and MeshJS.
        </p>
      </footer>
    </div>
  );
}
