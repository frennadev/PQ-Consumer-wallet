// Turns raw RPC / starknet.js / contract errors into one plain sentence for the user. The raw
// text stays available behind "Details" (see ui/components.tsx Err).

export interface FriendlyError {
  /** What happened and what to do, in plain words. */
  text: string;
  /** The original message when it adds anything (shown collapsed); null otherwise. */
  details: string | null;
}

const fmtStrk = (fri: string) => (Number(BigInt(fri)) / 1e18).toFixed(4);

/** A transaction the network refused at submission was never included: no fee was taken. */
const NOT_SENT = "Nothing was sent and no fee was charged.";

const RULES: [RegExp, (m: RegExpMatchArray, raw: string) => string][] = [
  [/exceed balance \((\d+)\)/i, (m) =>
    `Not enough STRK to cover this transaction's fee limit (your balance was ${fmtStrk(m[1]!)} STRK at the time). Add STRK and try again. ${NOT_SENT}`],
  [/Resources bounds.*exceed balance|exceed(s)? (the )?balance|insufficient (account )?balance|Insufficient max fee/i, () =>
    `Not enough STRK to cover this transaction's fee. Add STRK and try again. ${NOT_SENT}`],
  [/invalid transaction nonce|nonce.*(too (low|high)|invalid)|InvalidTransactionNonce/i, () =>
    "Another transaction from this account is still being processed. Wait a minute and try again."],
  [/Account: invalid signature|invalid signature|signature rejected|is_valid_signature/i, (_m, raw) =>
    /addInvokeTransaction|validation failed/i.test(raw)
      ? `The network rejected this account's signature. Check that the account is set up for these words, then try again. ${NOT_SENT}`
      : "The signature was rejected."],
  [/Transaction TTL|evicted from the mempool/i, () =>
    "The network dropped the transaction before including it, usually when it is busy. Check the account's history on Voyager before trying again."],
  [/AVNU 429/, () =>
    "The swap price service is busy (too many quotes for now). Wait a minute and try again."],
  [/429|too many requests|rate limit|cu limit|too fast/i, () =>
    "The network service is busy (rate limited). Wait a few seconds and try again, or add your own RPC URL in Settings."],
  [/fetch failed|Failed to fetch|NetworkError|ECONN|ETIMEDOUT|timeout|50[234]/i, () =>
    "Could not reach the Starknet network. Check your connection and try again."],
  [/Class hash .* not (found|declared)|ClassHashNotFound|is not declared/i, () =>
    "A contract this step needs is not available on this network yet."],
];

/** Readable reason from a Cairo revert: ('Migratable: invalid key proof') style felt strings. */
function revertReason(raw: string): string | null {
  const m = [...raw.matchAll(/\('([^']{3,80})'\)/g)].map((x) => x[1]!).filter((s) => !/^0x/.test(s));
  return m.length ? m[m.length - 1]! : null;
}

export function friendlyError(raw: string): FriendlyError {
  const msg = String(raw ?? "").trim();
  if (!msg) return { text: "Something went wrong.", details: null };
  for (const [re, say] of RULES) {
    const m = msg.match(re);
    if (m) return { text: say(m, msg), details: msg };
  }
  // Already a sentence written by this wallet (no RPC dump): show as is.
  const technical = /RPC:|starknet_|\{|0x[0-9a-f]{20,}|Error in the called contract|execution failed/i.test(msg);
  if (!technical) return { text: msg, details: null };
  const reason = revertReason(msg);
  if (reason) return { text: `The contract refused this transaction: ${reason}. Nothing changed.`, details: msg };
  return { text: "The network refused this request. Open Details for the technical message.", details: msg };
}
