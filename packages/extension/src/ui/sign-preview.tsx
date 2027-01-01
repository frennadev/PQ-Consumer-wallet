// Rabby-style pre-sign card: balances, expiry, decoded instructions, and warnings.
import { Icon } from "./icons.js";
import { Skeleton } from "./components.js";
import { NO_BALANCE_CHANGES, type SignPreviewJson } from "../shared/solana-preview.js";

export function SolanaSignCard({ preview, loading, swapFee }: { preview: SignPreviewJson | null; loading: boolean; swapFee?: { label: string; value: string } }) {
  if (loading || !preview) {
    return (
      <section class="sign-preview" aria-busy="true" aria-label="Simulating transaction">
        <div class="sign-card">
          <div class="sign-skel">
            <span class="sign-skel__status"><span class="spinner" /> Simulating</span>
            <Skeleton w="100%" />
            <Skeleton w="72%" />
          </div>
        </div>
      </section>
    );
  }
  const quiet = preview.status === "ok" && preview.changes.length === 0;
  const expiry = preview.expiry;
  return (
    <section class="sign-preview" aria-label="Transaction preview">
      {preview.warnings.map((warning) => (
        <div key={`${warning.code}:${warning.text}`} class={`sign-banner sign-banner--${warning.level === "danger" ? "danger" : "warn"}`} role={warning.level === "danger" ? "alert" : "status"}>
          <Icon name="alert" size={16} />
          <span>
            {warning.highSeverity && warning.code === "non-expiring" && <b class="badge badge--tiny badge--bad">Does not expire</b>}
            {warning.highSeverity && warning.code === "non-expiring" ? " " : ""}
            {warning.text}
          </span>
        </div>
      ))}
      <div class="sign-card">
        {preview.changes.map((change) => (
          <div class={`sign-row sign-row--${change.direction}`} key={`${change.mint}:${change.direction}`}>
            <span>{change.direction === "out" ? "You send" : "You receive"}</span>
            <b class="num">{change.direction === "out" ? "−" : "+"}{change.text}</b>
          </div>
        ))}
        {quiet && <p class="sign-empty">{NO_BALANCE_CHANGES}</p>}
        {swapFee && (
          <div class="sign-fee">
            <span>{swapFee.label}</span>
            <b>{swapFee.value}</b>
          </div>
        )}
        {preview.feeText && (
          <div class="sign-fee">
            <span>{preview.feeLamports === "0" ? "Network fee" : "Estimated network fee"}</span>
            <b class="num">{preview.feeText}</b>
          </div>
        )}
        {preview.feeNote && <p class="sign-fee-note">{preview.feeNote}</p>}
        {expiry && (
          <div class={`sign-expiry${expiry.highSeverity ? " sign-expiry--danger" : ""}`}>
            <span>Expires</span>
            <b>
              {expiry.label}
              {expiry.badge && <span class="badge badge--tiny badge--bad">{expiry.badge}</span>}
            </b>
          </div>
        )}
        {!!preview.decoded?.length && (
          <ol class="sign-decoded" aria-label="Decoded instructions">
            {preview.decoded.map((row, index) => (
              <li key={`${row.program}:${row.title}:${index}`} class={row.complete === false ? "sign-decoded--incomplete" : undefined}>
                <b>
                  {row.title}
                  {row.complete === false && <span class="badge badge--tiny badge--bad">Not fully decoded</span>}
                </b>
                <small>{row.detail}</small>
              </li>
            ))}
          </ol>
        )}
      </div>
    </section>
  );
}
