// Loads Solana and Starknet prices for the homepage without blocking one chain on the other.
import { useEffect, useMemo, useState } from "preact/hooks";
import { rpc } from "./rpc.js";
import { CORE_TOKENS } from "../shared/tokens.js";
import { WSOL } from "../shared/solana-net.js";
import { homepagePriceMints } from "../shared/solana-prices.js";
import { IS_MAINNET, isImportedAccount, type AccountView, type TokenBalance } from "../shared/types.js";
import {
  combinePortfolio, solanaHoldings, starknetHoldings, visibleAssets, xlayerHoldings,
  type ChainNetwork, type ChainPhase, type ChainSnapshot, type PortfolioAsset, type PortfolioFilter, type PortfolioTotals, type PricePhase,
} from "../shared/portfolio.js";

export function useHomePortfolio(opts: {
  account: AccountView | null;
  solanaNetwork: ChainNetwork;
  solanaPhase: ChainPhase;
  lamports: string;
  tokens: { mint: string; symbol: string; amount: string; decimals: number }[];
  refresh: number;
  filter: PortfolioFilter;
  xlayer?: { phase: ChainPhase; okb: string; tokens: { address: string; symbol: string; balance: string; decimals: number; usd?: number; native?: boolean }[] } | null;
}): { totals: PortfolioTotals; assets: PortfolioAsset[] } {
  const { account, solanaNetwork, solanaPhase, lamports, tokens, refresh, filter, xlayer: xlayerInput } = opts;
  const priceSolana = solanaNetwork === "mainnet" && solanaPhase === "ready";
  const mintKey = homepagePriceMints(WSOL, tokens).join("|");
  const [solPrices, setSolPrices] = useState<{ phase: PricePhase; prices: Record<string, number> | null }>({ phase: "loading", prices: null });
  useEffect(() => {
    if (!priceSolana) { setSolPrices({ phase: "unavailable", prices: null }); return; }
    let live = true;
    setSolPrices((prev) => (prev.phase === "ready" ? prev : { phase: "loading", prices: prev.prices }));
    const mints = mintKey ? mintKey.split("|") : [WSOL];
    rpc<Record<string, number>>("solanaPrices", { mints })
      .then((row) => { if (live) setSolPrices({ phase: "ready", prices: row ?? {} }); })
      .catch(() => { if (live) setSolPrices((prev) => (prev.phase === "ready" ? prev : { phase: "unavailable", prices: null })); });
    return () => { live = false; };
  }, [priceSolana, mintKey, refresh]);

  const [core, setCore] = useState<{ STRK: number; ETH: number } | null | undefined>(IS_MAINNET ? undefined : null);
  useEffect(() => {
    if (!IS_MAINNET) { setCore(null); return; }
    let live = true;
    rpc<Record<"STRK" | "ETH", { price: string; decimals: number }> | null>("usdPrices")
      .then((row) => {
        if (!live) return;
        setCore(row ? { STRK: Number(row.STRK.price) / 10 ** row.STRK.decimals, ETH: Number(row.ETH.price) / 10 ** row.ETH.decimals } : null);
      })
      .catch(() => { if (live) setCore(null); });
    return () => { live = false; };
  }, [refresh, account?.id]);

  const [others, setOthers] = useState<{ id: string; rows: TokenBalance[] | null; loading: boolean } | null>(null);
  useEffect(() => {
    if (!account || account.status === "undeployed" || isImportedAccount(account)) {
      setOthers(account ? { id: account.id, rows: [], loading: false } : null);
      return;
    }
    let live = true;
    const id = account.id;
    rpc<{ rows: TokenBalance[]; at: number } | null>("otherTokens", { id, cached: true })
      .then((cached) => { if (live && cached) setOthers((prev) => (prev && prev.id === id && prev.rows && !prev.loading ? prev : { id, rows: cached.rows, loading: true })); })
      .catch(() => {});
    rpc<TokenBalance[]>("otherTokens", { id })
      .then((rows) => { if (live) setOthers({ id, rows, loading: false }); })
      .catch(() => { if (live) setOthers((prev) => (prev && prev.id === id && prev.rows ? { ...prev, loading: false } : { id, rows: null, loading: false })); });
    return () => { live = false; };
  }, [account?.id, account?.status, account?.balancesCachedAt, refresh]);

  return useMemo(() => {
    const solana: ChainSnapshot = {
      chain: "solana",
      network: solanaNetwork,
      phase: solanaPhase,
      prices: solanaNetwork !== "mainnet" ? "unavailable" : solanaPhase === "ready" ? solPrices.phase : "loading",
      assets: solanaPhase === "ready" ? solanaHoldings({ lamports, tokens, prices: solPrices.prices, network: solanaNetwork, wsol: WSOL }) : [],
    };
    const imported = isImportedAccount(account);
    const phase: ChainPhase = imported ? "ready" : !account ? "loading" : account.balances ? "ready" : account.balancesError ? "error" : "loading";
    const mine = account && others?.id === account.id ? others : null;
    const waitingExtras = !!account && account.status !== "undeployed" && phase === "ready" && IS_MAINNET && (!mine || (mine.loading && !mine.rows));
    const starknetPrices: PricePhase = !IS_MAINNET ? "unavailable" : phase !== "ready" ? "loading" : core === undefined ? "loading" : core === null ? "unavailable" : "ready";
    // An imported Solana account has no Starknet side. Keep that chain out of the total.
    const starknet: ChainSnapshot = imported ? {
      chain: "starknet",
      network: "testnet",
      phase: "ready",
      prices: "unavailable",
      assets: [],
    } : {
      chain: "starknet",
      network: IS_MAINNET ? "mainnet" : "testnet",
      phase,
      prices: starknetPrices,
      updating: waitingExtras && starknetPrices === "ready",
      assets: phase === "ready" && account?.balances ? starknetHoldings({
        strk: account.balances.STRK,
        eth: account.balances.ETH,
        strkAddress: CORE_TOKENS.STRK,
        ethAddress: CORE_TOKENS.ETH,
        prices: core ?? null,
        network: IS_MAINNET ? "mainnet" : "testnet",
        others: mine?.rows ?? [],
      }) : [],
    };
    const xlayerPhase = xlayerInput?.phase ?? "loading";
    const xlayer: ChainSnapshot = {
      chain: "xlayer",
      network: "mainnet",
      phase: xlayerPhase,
      prices: xlayerPhase === "ready" ? "ready" : xlayerPhase === "error" ? "unavailable" : "loading",
      assets: xlayerPhase === "ready" && xlayerInput ? xlayerHoldings({ okb: xlayerInput.okb, tokens: xlayerInput.tokens }) : [],
    };
    return { totals: combinePortfolio(solana, starknet, xlayer), assets: visibleAssets(solana, starknet, filter, xlayer) };
  }, [account, solanaNetwork, solanaPhase, lamports, tokens, filter, solPrices, core, others, xlayerInput]);
}
