// Post-quantum X Layer accounts. The ML-DSA-65 key is derived from the recovery words.
// Authorization is checked on chain by the native precompile. The secp256k1 key only
// deploys the account, moves funds onto it, and can submit a signed call to pay gas.
import { ethereumPrivateKey } from "@pq-vault/kit";
import { sessionSeed, isUnlocked } from "./wallet.js";
import { addressFromPrivateKey, signTransaction } from "../shared/xlayer-tx.js";
import { checksumAddress, decodeUint, hexOf, isEvmAddress, selector } from "../shared/xlayer-codec.js";
import { quoteFees, formatOkb, hexToBig, type FeeQuote } from "../shared/xlayer-gas.js";
import {
  XLAYER_CHAIN_ID, XLAYER_NAME, XLAYER_PQ_FACTORY, XLAYER_PQ_UI_ENABLED, XLAYER_RPCS, xlayerExplorerTx,
} from "../shared/xlayer-net.js";
import {
  encodeCreateAccount, encodeExecuteSigned, encodeGetAddress, encodeNonce, encodePublicKey,
  pqAccountSalt, pqDigest, predictPqAccount, relayerConfigured, XLAYER_PQ_RELAYER_URL,
  type PqCall,
} from "../shared/xlayer-pq.js";
import { xlayerMldsaFromSeed, xlayerMldsaSign, xlayerMldsaVerify, MLDSA65_PK } from "../shared/xlayer-mldsa.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils";

const RPC_TIMEOUT_MS = 15_000;
/** Left on the original address so it can still submit signed calls and pay gas. */
export const PQ_GAS_RESERVE_WEI = 5n * 10n ** 15n; // 0.005 OKB

export interface PqStatus {
  factory: string;
  factoryReady: boolean;
  eoa: string;
  account: string;
  active: boolean;
  nonce: string;
  publicKey: string;
  relayer: boolean;
}

async function rpc(method: string, params: unknown[] = []): Promise<any> {
  let last: unknown;
  for (const url of XLAYER_RPCS) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
      });
      if (!res.ok) throw new Error(`RPC ${res.status}`);
      const body = await res.json();
      if (body?.error) throw new Error(String(body.error.message || "RPC error"));
      return body.result;
    } catch (error) {
      last = error;
    }
  }
  throw last instanceof Error ? last : new Error("Could not reach X Layer.");
}

async function withKeys<T>(index: number, fn: (keys: {
  eoaKey: string;
  eoa: string;
  publicKey: Uint8Array;
  secretKey: Uint8Array;
}) => Promise<T>): Promise<T> {
  if (!(await isUnlocked())) throw new Error("locked");
  const seed = await sessionSeed();
  const eoaKey = ethereumPrivateKey(seed, index);
  const pq = xlayerMldsaFromSeed(seed, index);
  try {
    return await fn({ eoaKey, eoa: addressFromPrivateKey(eoaKey), publicKey: pq.publicKey, secretKey: pq.secretKey });
  } finally {
    pq.secretKey.fill(0);
    pq.keySeed.fill(0);
  }
}

function factoryReady(): boolean {
  return XLAYER_PQ_UI_ENABLED && isEvmAddress(XLAYER_PQ_FACTORY);
}

export async function pqStatus(index: number): Promise<PqStatus> {
  return withKeys(index, async ({ eoa, publicKey }) => {
    const factory = factoryReady() ? checksumAddress(XLAYER_PQ_FACTORY) : "";
    const account = factory ? predictPqAccount(factory, publicKey, eoa, index) : "";
    let active = false;
    let nonce = "0";
    if (account) {
      const code = String(await rpc("eth_getCode", [account, "latest"]) ?? "0x");
      active = code.length > 2;
      if (active) {
        try { nonce = decodeUint(String(await rpc("eth_call", [{ to: account, data: encodeNonce() }, "latest"]))).toString(); }
        catch { nonce = "0"; }
        try {
          const stored = String(await rpc("eth_call", [{ to: account, data: encodePublicKey() }, "latest"]));
          const hex = stored.startsWith("0x") ? stored.slice(2) : stored;
          const len = Number(BigInt("0x" + hex.slice(64, 128)));
          const onchain = hex.slice(128, 128 + len * 2);
          if (onchain.toLowerCase() !== bytesToHex(publicKey)) active = false;
        } catch { /* a missing view means this is not our account */ }
      }
    }
    return {
      factory,
      factoryReady: !!factory,
      eoa,
      account,
      active,
      nonce,
      publicKey: "0x" + bytesToHex(publicKey),
      relayer: relayerConfigured(),
    };
  });
}

export async function pqAddress(index: number): Promise<string | null> {
  // No factory on this network means no such account: skip the key generation.
  if (!factoryReady()) return null;
  const status = await pqStatus(index);
  return status.active ? status.account : null;
}

async function feeFor(from: string, to: string, value: bigint, data: string): Promise<FeeQuote> {
  let estimated = 21_000n;
  try {
    estimated = hexToBig(await rpc("eth_estimateGas", [{ from, to, value: "0x" + value.toString(16), data }]));
  } catch {
    estimated = data && data !== "0x" ? 400_000n : 21_000n;
  }
  const block = await rpc("eth_getBlockByNumber", ["latest", false]);
  const base = block?.baseFeePerGas ? hexToBig(block.baseFeePerGas) : null;
  let priority = 1n;
  try { priority = hexToBig(await rpc("eth_maxPriorityFeePerGas")); } catch { /* keep 1 wei */ }
  const gasPrice = hexToBig(await rpc("eth_gasPrice"));
  return quoteFees({ estimatedGas: estimated, baseFeePerGas: base, priorityFeePerGas: priority, gasPrice });
}

async function sendEoa(privateKey: string, from: string, tx: { to: string; value: bigint; data: string }): Promise<string> {
  const nonce = hexToBig(await rpc("eth_getTransactionCount", [from, "pending"]));
  const fees = await feeFor(from, tx.to, tx.value, tx.data);
  const signed = signTransaction({
    chainId: XLAYER_CHAIN_ID,
    nonce,
    to: tx.to,
    value: tx.value,
    data: tx.data,
    gasLimit: fees.gasLimit,
    ...(fees.eip1559
      ? { maxFeePerGas: fees.maxFeePerGas, maxPriorityFeePerGas: fees.maxPriorityFeePerGas }
      : { gasPrice: fees.gasPrice }),
  }, privateKey);
  return String(await rpc("eth_sendRawTransaction", [signed.raw]));
}

async function waitOk(hash: string): Promise<void> {
  for (let i = 0; i < 40; i++) {
    const receipt = await rpc("eth_getTransactionReceipt", [hash]);
    if (receipt) {
      if (receipt.status === "0x1" || receipt.status === "0x01") return;
      throw new Error("The X Layer transaction failed.");
    }
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  throw new Error("X Layer did not confirm the transaction in time.");
}

export interface UpgradePreview {
  holdId: string;
  account: string;
  eoa: string;
  feeOkb: string;
  lines: { label: string; value: string }[];
}

const upgrades = new Map<string, { index: number; accountId: string }>();

export async function prepareUpgrade(index: number, accountId: string): Promise<UpgradePreview> {
  if (!XLAYER_PQ_UI_ENABLED) {
    throw new Error("X Layer post-quantum accounts are not available in this build.");
  }
  if (!factoryReady()) {
    throw new Error("The post-quantum factory is not deployed on this network yet.");
  }
  return withKeys(index, async ({ eoa, publicKey }) => {
    const status = await pqStatus(index);
    if (status.active) throw new Error("This X Layer account is already post-quantum.");
    const factory = checksumAddress(XLAYER_PQ_FACTORY);
    const salt = pqAccountSalt(eoa, index);
    const predicted = predictPqAccount(factory, publicKey, eoa, index);
    const onchain = String(await rpc("eth_call", [{ to: factory, data: encodeGetAddress(publicKey, salt) }, "latest"]));
    const got = checksumAddress("0x" + onchain.slice(-40));
    if (got.toLowerCase() !== predicted.toLowerCase()) throw new Error("The factory address did not match the derived account.");
    const data = encodeCreateAccount(publicKey, salt);
    const fees = await feeFor(eoa, factory, 0n, data);
    const holdId = hexOf(crypto.getRandomValues(new Uint8Array(16)));
    upgrades.set(holdId, { index, accountId });
    return {
      holdId,
      account: predicted,
      eoa,
      feeOkb: formatOkb(fees.feeWei),
      lines: [
        { label: "New account", value: predicted },
        { label: "Current address", value: eoa },
        { label: "Signing", value: "ML-DSA-65" },
        { label: "Network fee", value: `${formatOkb(fees.feeWei)} OKB` },
        { label: "Network", value: XLAYER_NAME },
      ],
    };
  });
}

export async function runUpgrade(holdId: string): Promise<{ hash: string; moveHash?: string; account: string }> {
  if (!XLAYER_PQ_UI_ENABLED) {
    throw new Error("X Layer post-quantum accounts are not available in this build.");
  }
  const entry = upgrades.get(holdId);
  if (!entry) throw new Error("This review expired. Go back and try again.");
  return withKeys(entry.index, async ({ eoaKey, eoa, publicKey }) => {
    const factory = checksumAddress(XLAYER_PQ_FACTORY);
    const salt = pqAccountSalt(eoa, entry.index);
    const account = predictPqAccount(factory, publicKey, eoa, entry.index);
    const code = String(await rpc("eth_getCode", [account, "latest"]) ?? "0x");
    let hash = "";
    if (code.length <= 2) {
      hash = await sendEoa(eoaKey, eoa, { to: factory, value: 0n, data: encodeCreateAccount(publicKey, salt) });
      await waitOk(hash);
    }
    const balance = hexToBig(await rpc("eth_getBalance", [eoa, "latest"]));
    let moveHash: string | undefined;
    if (balance > PQ_GAS_RESERVE_WEI + 10n ** 15n) {
      const moved = balance - PQ_GAS_RESERVE_WEI;
      moveHash = await sendEoa(eoaKey, eoa, { to: account, value: moved, data: "0x" });
      await waitOk(moveHash);
    }
    upgrades.delete(holdId);
    return { hash: hash || moveHash || "", moveHash, account };
  });
}

export function dropUpgrade(holdId: string) {
  upgrades.delete(holdId);
}

export async function signAndSubmit(index: number, calls: PqCall[]): Promise<string> {
  return withKeys(index, async ({ eoaKey, eoa, publicKey, secretKey }) => {
    const status = await pqStatus(index);
    if (!status.active) throw new Error("Upgrade this X Layer account to post-quantum first.");
    const nonce = BigInt(status.nonce);
    const digest = pqDigest(XLAYER_CHAIN_ID, status.account, nonce, calls);
    const signature = xlayerMldsaSign(digest, secretKey);
    if (!xlayerMldsaVerify(signature, digest, publicKey)) throw new Error("The ML-DSA-65 signature did not verify.");
    if (publicKey.length !== MLDSA65_PK) throw new Error("bad key");
    const data = encodeExecuteSigned(calls, nonce, signature);
    if (relayerConfigured(XLAYER_PQ_RELAYER_URL)) {
      const res = await fetch(XLAYER_PQ_RELAYER_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ chainId: XLAYER_CHAIN_ID, account: status.account, data }),
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) throw new Error("The relayer did not accept this transaction.");
      const body = await res.json() as { hash?: string };
      if (!body.hash) throw new Error("The relayer did not return a transaction hash.");
      return body.hash;
    }
    return sendEoa(eoaKey, eoa, { to: status.account, value: 0n, data });
  });
}

export { xlayerExplorerTx, selector };
