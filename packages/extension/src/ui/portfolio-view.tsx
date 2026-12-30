// Hero for the homepage: one Total Balance, with All / Solana / Starknet underneath.
import type { ComponentChildren } from "preact";
import { Skeleton, Sky, fmtUsd, type Lights } from "./components.js";
import { Icon, type IconName } from "./icons.js";
import { chainPillDetail, portfolioWaiting, type PillDetail, type PortfolioFilter, type PortfolioTotals } from "../shared/portfolio.js";

const PILLS: { id: PortfolioFilter; label: string; icon: IconName }[] = [
  { id: "all", label: "All", icon: "chainAll" },
  { id: "solana", label: "Solana", icon: "chainSolana" },
  { id: "starknet", label: "Starknet", icon: "chainStarknet" },
  { id: "xlayer", label: "X Layer", icon: "chainXLayer" },
];

function allDetail(totals: PortfolioTotals): PillDetail {
  if (totals.totalUsd != null) return { usd: totals.totalUsd };
  if (portfolioWaiting(totals)) return "loading";
  if (totals.solana.phase === "error" && totals.starknet.phase === "error") return "error";
  if (totals.solana.network === "testnet" && totals.starknet.network === "testnet") return "testnet";
  return "unavailable";
}

function pillText(detail: PillDetail): string {
  if (detail === "loading") return "Loading";
  if (detail === "error") return "Unavailable";
  if (detail === "testnet") return "Testnet";
  if (detail === "unavailable") return "No price";
  return fmtUsd(detail.usd);
}

function headSize(text: string): string {
  return text.length > 13 ? " is-xs" : text.length > 10 ? " is-sm" : "";
}

export function PortfolioHero({
  seed, totals, filter, onFilter, status, caption, address, testnetHero, lights = "two", solanaOnly = false,
}: {
  seed: string;
  /** Which signature discs the panel lights: the protection of what this view shows. */
  lights?: Lights;
  totals: PortfolioTotals;
  filter: PortfolioFilter;
  onFilter: (filter: PortfolioFilter) => void;
  status?: ComponentChildren;
  caption?: string | null;
  address?: ComponentChildren;
  /** A testnet SOL figure. Shown as the hero only when nothing on mainnet can be priced. */
  testnetHero?: { amount: string; unit: string; label: string } | null;
  /** Imported Solana accounts have no Starknet side. */
  solanaOnly?: boolean;
}) {
  const testnetOnly = totals.totalUsd == null && !totals.partial && !!testnetHero
    && totals.solana.network === "testnet" && totals.starknet.network === "testnet";
  const waiting = !testnetOnly && portfolioWaiting(totals);
  const text = totals.totalUsd == null ? "" : fmtUsd(totals.totalUsd);
  return (
    <Sky seed={seed} lights={lights} layout="portfolio">
      {status}
      <span class="sky__chain">
        <b>{testnetOnly ? "Testnet balance" : "Total balance"}</b>
        {testnetOnly && <span class="badge badge--warn">{testnetHero?.label}</span>}
      </span>
      <div class="sky__balance" aria-live="polite">
        {testnetOnly && testnetHero ? (
          <><b class={`num${headSize(testnetHero.amount)}`}>{testnetHero.amount}</b><span>{testnetHero.unit}</span></>
        ) : waiting ? <b class="num"><Skeleton w="7ch" /></b> : <b class={`num${headSize(text || "—")}`}>{text || "—"}</b>}
      </div>
      <div class="balance-pills" role="tablist" aria-label="Balance by network">
        {(solanaOnly ? PILLS.filter((pill) => pill.id === "solana") : PILLS).map((pill) => {
          const detail = pill.id === "all"
            ? allDetail(totals)
            : chainPillDetail(pill.id === "solana" ? totals.solana : pill.id === "xlayer" ? totals.xlayer : totals.starknet, pill.id === "solana" ? totals.solanaUsd : pill.id === "xlayer" ? totals.xlayerUsd : totals.starknetUsd);
          return (
            <button type="button" role="tab" aria-selected={filter === pill.id} key={pill.id} onClick={() => onFilter(pill.id)}>
              <span class="balance-pills__label"><Icon name={pill.icon} size={13} />{pill.label}</span>
              <small>{detail === "loading" ? <span class="spinner spinner--xs" aria-label="Loading" /> : pillText(detail)}</small>
            </button>
          );
        })}
      </div>
      {caption && <p class="sky__caption">{caption}</p>}
      {!testnetOnly && testnetHero && (
        <p class="testnet-strip">
          <span class="badge badge--warn">{testnetHero.label}</span>
          <b class="num">{testnetHero.amount} {testnetHero.unit}</b>
          <span>Not in this total</span>
        </p>
      )}
      {address}
    </Sky>
  );
}
