// Unified Activity tab: Solana + Starknet history with PQ badges and explorer proof links.
import { useEffect, useState } from "preact/hooks";
import { Header, Skeleton } from "./components.js";
import { Icon, type IconName } from "./icons.js";
import { rpc } from "./rpc.js";
import type { ActivityFeedResult, ActivityFilter, ActivityItem } from "../shared/activity.js";

const FILTERS: { id: ActivityFilter; label: string; icon: IconName }[] = [
  { id: "all", label: "All", icon: "chainAll" },
  { id: "solana", label: "Solana", icon: "chainSolana" },
  { id: "starknet", label: "Starknet", icon: "chainStarknet" },
  { id: "xlayer", label: "X Layer", icon: "chainXLayer" },
];

export function PopupTabs({ tab, onHome, onActivity }: { tab: "home" | "activity"; onHome: () => void; onActivity: () => void }) {
  return (
    <nav class="popup-tabs" aria-label="Wallet">
      <button type="button" aria-current={tab === "home" ? "page" : undefined} onClick={onHome}>Home</button>
      <button type="button" aria-current={tab === "activity" ? "page" : undefined} onClick={onActivity}>Activity</button>
    </nav>
  );
}

function Row({ item }: { item: ActivityItem }) {
  const open = () => { window.open(item.explorerUrl, "_blank", "noopener,noreferrer"); };
  return (
    <li>
      <button type="button" class="activity-row" onClick={open}>
        <span class={`tx__icon tx__icon--${item.status === "failed" || item.status === "reverted" ? "bad" : item.action === "Receive" ? "receive" : "send"}`}>
          <Icon name={item.status === "failed" || item.status === "reverted" ? "alert" : item.action === "Receive" ? "receive" : item.action === "Swap" ? "swap" : item.action === "Protect" || item.action === "Starknet Upgrade" || item.action === "Vector Migrate" || item.action === "Migrate" ? "shield" : "send"} size={16} />
        </span>
        <span class="activity-row__main">
          <span class="activity-row__title">
            <b>{item.action}</b>
            <span class={`badge badge--tiny${item.statusLabel === "Failed" ? " badge--bad" : item.statusLabel === "Pending" ? " badge--pending" : ""}`}>{item.statusLabel}</span>
          </span>
          <small>
            {item.summary ? `${item.summary} · ` : ""}
            {item.when || (item.chain === "solana" ? "Solana" : item.chain === "xlayer" ? "X Layer" : "Starknet")}
          </small>
          <span class="activity-row__badges">
            {item.badge
              ? <span class="badge badge--tiny badge--ours">{item.badge}</span>
              : <span class="badge badge--tiny">{item.scheme === "Ed25519" ? "Ed25519. Not post-quantum." : item.scheme}</span>}
          </span>
        </span>
        <a
          class="activity-row__ext"
          href={item.explorerUrl}
          target="_blank"
          rel="noreferrer"
          title="Open explorer proof"
          aria-label="Open explorer proof"
          onClick={(e) => e.stopPropagation()}
        >
          <Icon name="external" size={14} />
        </a>
      </button>
    </li>
  );
}

export function ActivityScreen({
  accountId, index, onBack, solanaOnly = false,
}: {
  accountId: string;
  index: number;
  onBack: () => void;
  solanaOnly?: boolean;
}) {
  const [filter, setFilter] = useState<ActivityFilter>(solanaOnly ? "solana" : "all");
  const [feed, setFeed] = useState<(ActivityFeedResult & { clusterLabel?: string }) | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);

  const load = (next: ActivityFilter) => {
    setLoading(true);
    setErr(null);
    rpc<ActivityFeedResult & { clusterLabel?: string }>("activityFeed", { accountId, index, filter: next })
      .then((page) => { setFeed(page); })
      .catch((e) => { setErr(e instanceof Error ? e.message : String(e)); })
      .finally(() => setLoading(false));
  };

  useEffect(() => { load(filter); }, [accountId, index, filter]);

  const items = feed?.items ?? [];
  return (
    <main class="activity-screen">
      <Header title="Activity" onBack={onBack} />
      <div class="balance-pills activity-pills" role="tablist" aria-label="Activity by network">
        {FILTERS.filter((pill) => !solanaOnly || pill.id !== "starknet").map((pill) => (
          <button type="button" role="tab" aria-selected={filter === pill.id} key={pill.id} onClick={() => setFilter(pill.id)}>
            <span class="balance-pills__label"><Icon name={pill.icon} size={13} />{pill.label}</span>
          </button>
        ))}
      </div>
      {feed?.captions.map((caption) => <p key={caption} class="activity-caption" role="status">{caption}</p>)}
      {loading && !feed && (
        <ul class="txs" aria-label="Loading activity">
          {Array.from({ length: 5 }, (_, k) => <li key={k} class="tx tx--ghost"><span class="tx__icon" /><span class="tx__main"><Skeleton w="40%" /><Skeleton w="60%" /></span></li>)}
        </ul>
      )}
      {!loading && !items.length && !err && (
        <div class="empty">
          <span class="empty__icon"><Icon name="history" size={22} /></span>
          <strong>No activity yet</strong>
          <p>{solanaOnly ? "Sends, swaps, and incoming transfers from this Solana account show up here." : "Sends, swaps, protects, and incoming transfers from Solana, Starknet, and X Layer show up here."}</p>
        </div>
      )}
      {!!items.length && (
        <ul class="activity-list" aria-label="Activity">
          {items.map((item) => <Row key={`${item.chain}:${item.id}`} item={item} />)}
        </ul>
      )}
      {err && <p class="error">{err}</p>}
      {err && <button type="button" class="btn ghost" onClick={() => load(filter)}>Try again</button>}
    </main>
  );
}
