// Turns raw RPC / starknet.js / contract errors into one plain sentence for the user. The raw
// text stays available behind "Details" (see ui/components.tsx Err).
import { NETWORK_LABEL } from "./network.js";
import { JUST_UPGRADED_REOPEN } from "./signing-policy.js";

export interface FriendlyError {
  /** What happened and what to do, in plain words. */
  text: string;
  /** The original message when it adds anything (shown collapsed); null otherwise. */
  details: string | null;
}

const fmtStrk = (fri: string) => (Number(BigInt(fri)) / 1e18).toFixed(4);

/** A transaction the network refused at submission was never included: no fee was taken. */
const NOT_SENT = "Nothing was sent and no fee was charged.";

/** Network fees moved above the limits signed at review time: a fresh review fixes it. */
const FEES_ROSE = `Network fees rose since your review. Review again to get a new fee. ${NOT_SENT}`;

const RELAYER_RENT = "The relayer cannot pay this vault's rent right now. Nothing was sent. Try again later.";
const VAULT_EXISTS = "This vault is already on chain. You can use it now.";
const REVIEW_GONE = "This review is no longer available. Go back and review the transaction again.";
const SPONSOR_OFF = "Sponsored transactions are not available right now. You can still pay with STRK.";

function vaultProgramMessage(raw: string): string | null {
  if (/AccountAlreadyInitialized|already in use|already initialized/i.test(raw)) return VAULT_EXISTS;
  if (/insufficient lamports|ResultWithNegativeLamports/i.test(raw)) return RELAYER_RENT;
  if (/custom program error: 0x1\b|"Custom"\s*:\s*1\b|InstructionError.:\s*\[\s*\d+\s*,\s*\{\s*"Custom"\s*:\s*1/i.test(raw)) {
    return /create|rent|lamport|fee payer/i.test(raw)
      ? RELAYER_RENT
      : "The vault refused this Falcon check. Nothing was sent. Review the transaction again.";
  }
  if (/custom program error: 0x9\b|"Custom"\s*:\s*9\b/i.test(raw)) return "The vault accounts in this transaction do not match. Nothing was sent. Review it again.";
  if (/custom program error: 0xa\b|"Custom"\s*:\s*10\b/i.test(raw)) return "This vault's rent is too low for the network. Nothing was sent. Review it again.";
  return null;
}

const RULES: [RegExp, (m: RegExpMatchArray, raw: string) => string][] = [
  [/^this vault is not on chain yet\.?$/i, () => "This vault is not on chain yet. Create it first."],
  [/^review this again\.?$/i, () => REVIEW_GONE],
  [/^This vault is already on chain/i, () => VAULT_EXISTS],
  [/PAYMASTER_API_KEY|AVNU_PAYMASTER_API_KEY|paymaster is not configured|Sponsored transactions are not configured/i, () => SPONSOR_OFF],
  [/^No relayer set, so this cannot be sent\.?$/i, () => "No relayer is set, so this cannot be sent."],
  [/^a relayer has to pay the rent/i, () => "A relayer has to pay the rent for a new vault, and none is set."],
  [/The relayer cannot pay this vault's rent/i, () => RELAYER_RENT],
  [/MaxLoadedAccountsDataSizeExceeded/i, () => "This route's programs do not fit in the 8 MiB limit. Try a smaller amount or a different pair."],
  [/AccountAlreadyInitialized|already in use/i, () => VAULT_EXISTS],
  [/insufficient lamports|ResultWithNegativeLamports/i, () => RELAYER_RENT],
  [/custom program error: 0x1\b|"Custom"\s*:\s*1\b|InstructionError.:\s*\[\s*\d+\s*,\s*\{\s*"Custom"\s*:\s*1/i, (_m, raw) =>
    /create|rent|lamport|fee payer/i.test(raw)
      ? RELAYER_RENT
      : "The vault refused this Falcon check. Nothing was sent. Review the transaction again."],
  [/custom program error: 0x9\b|"Custom"\s*:\s*9\b/i, () => "The vault accounts in this transaction do not match. Nothing was sent. Review it again."],
  [/custom program error: 0xa\b|"Custom"\s*:\s*10\b/i, () => "This vault's rent is too low for the network. Nothing was sent. Review it again."],
  [/^Simulation:/i, (_m, raw) => {
    const mapped = vaultProgramMessage(raw);
    if (mapped) return mapped;
    const rest = raw.replace(/^Simulation:\s*/i, "").trim();
    if (/^[A-Z]/.test(rest) && !/InstructionError|Custom|0x[0-9a-f]/i.test(rest)) return rest;
    return "The simulation failed, so nothing was signed.";
  }],
  [/base64 encoded data too large|1232-byte packet limit|4096-byte packet limit/i, () => "This transaction is too large for the network, so nothing was signed."],
  [/^RPC error$/i, () => "The network did not answer. Try again."],
  [/^rpc failed\.?$/i, () => "Could not reach Solana. Try again."],
  [/custom program error: 0x4\b|"Custom"\s*:\s*4\b|InstructionError.:\s*\[\s*0\s*,\s*\{\s*"Custom"\s*:\s*4/i, () => "This request expired. Try again."],
  [/blockhash not found|Blockhash not found/i, () => "The network's recent blockhash expired. Review again."],
  // The background answers "locked" to every call after auto-lock (index.ts); the popup routes to
  // Unlock and keeps what was typed (ui/rpc.ts).
  [/^locked$/, () => "The wallet locked itself after a while without use. Unlock to continue; what you entered is kept."],
  [/^wrong password$/i, () => "Incorrect password. Try again."],
  [/^no response from the wallet background$/, () => "The wallet did not answer. Try again; if it keeps happening, close the wallet and open it again."],
  // Stored status was still classical, but the chain class is already hybrid (the upgrade just landed).
  [/refusing to sign: this account is upgraded to hybrid/i, () => JUST_UPGRADED_REOPEN],
  // Before the balance rules: these are the transfer itself, not the fee.
  [/ERC20: insufficient balance|u256_sub Overflow/i, () =>
    `You don't have enough of this token for this. ${NOT_SENT}`],
  [/exceed balance \((\d+)\)/i, (m) =>
    `Not enough STRK to cover this transaction's fee limit (your balance was ${fmtStrk(m[1]!)} STRK at the time). Add STRK and try again. ${NOT_SENT}`],
  // RPC 0.8+ error 53 (resources don't cover the minimal fee) and the sequencer's price-bound
  // messages: the bounds from the review are too low now, the balance is not the problem.
  [/\b53: |resources don'?t cover|minimal transaction (fee|cost)|Max fee is smaller than the minimal|gas price .{0,80}(lower|smaller|less) than|Insufficient max (L1 |L2 |L1 data |L1Data|L1|L2)?\s*gas price|Insufficient max fee|FEE_BELOW_MINIMUM|fee below minimum|REPLACEMENT_TRANSACTION_UNDERPRICED|replacement transaction underpriced/i, () => FEES_ROSE],
  [/Resources bounds.*exceed balance|exceed(s)? (the )?balance|insufficient account balance|\b54: |Account balance is smaller than/i, () =>
    `Not enough STRK to cover this transaction's fee. Add STRK and try again. ${NOT_SENT}`],
  [/invalid transaction nonce|nonce.*(too (low|high)|invalid)|InvalidTransactionNonce/i, () =>
    "Your previous transaction from this account is still being processed. Wait until it is confirmed, then review again. Nothing was sent."],
  [/Account: invalid signature|invalid signature|signature rejected|is_valid_signature/i, (_m, raw) =>
    /addInvokeTransaction|validation failed/i.test(raw)
      ? `The network rejected this account's signature. Check that the account is set up for these words, then try again. ${NOT_SENT}`
      : "The signature was rejected."],
  [/Transaction TTL|evicted from the mempool/i, () =>
    "The network dropped the transaction before including it, usually when it is busy. Check the account's history on Voyager before trying again."],
  [/Contract not found/i, () => `No account is deployed at this address on Starknet ${NETWORK_LABEL}.`],
  [/Requested entrypoint does not exist|ENTRYPOINT_NOT_FOUND|Entry ?point .{0,80} not found/i, () => "This address isn't a token contract."],
  [/AVNU 429/, () =>
    "The swap price service is busy (too many quotes for now). Wait a minute and try again."],
  [/\b429\b|too many requests|rate limit|cu limit|too fast/i, () =>
    "The network service is busy (rate limited). Wait a few seconds and try again, or add your own RPC URL in Settings."],
  [/fetch failed|Failed to fetch|NetworkError|ECONN|ETIMEDOUT|timeout|\b50[234]\b/i, (_m, raw) =>
    /jupiter|solana/i.test(raw)
      ? "Could not reach Solana. Check your connection and try again."
      : "Could not reach the Starknet network. Check your connection and try again."],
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
    if (m) return { text: say(m, msg), details: /^(locked|wrong password|no response from the wallet background)$/i.test(msg) ? null : msg };
  }
  // Already a sentence written by this wallet (no RPC dump): show as is.
  const technical = /RPC:|starknet_|\{|0x[0-9a-f]{20,}|Error in the called contract|execution failed/i.test(msg);
  if (!technical) {
    if (/^[a-z]/.test(msg)) {
      const text = msg.charAt(0).toUpperCase() + msg.slice(1);
      return { text: /[.!?]$/.test(text) ? text : `${text}.`, details: msg };
    }
    return { text: msg, details: null };
  }
  const reason = revertReason(msg);
  if (reason) return { text: `The contract refused this transaction: ${reason}. Nothing changed.`, details: msg };
  return { text: "The network refused this request. Open Details for the technical message.", details: msg };
}
