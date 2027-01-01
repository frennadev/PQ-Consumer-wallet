import { refuseDirectWhenShared } from "../../../extension/src/shared/shared-vault";
import { signEd25519 } from "../../../kit/src/solana";
import {
  SOLANA_PROGRAM_ID,
  SYSTEM_PROGRAM,
  TOKEN_2022_PROGRAM,
  TOKEN_PROGRAM,
  WSOL,
} from "../../../extension/src/shared/solana-net";
import {
  FALCON_SIG,
  MLDSA_SIG_LEN,
  PURSE_RENT,
  VAULT_LEN,
  VAULT_RENT,
  VAULT_RENT_MLDSA,
  schemeOfVault,
  associatedTokenAddress,
  b58decode,
  b58encode,
  expiryFor,
  findPursePda,
  findVaultPda,
  initMessage,
  initMldsaInstruction,
  mldsaVaultId,
  solTransferAction,
  spendInstruction,
  spendMessageV2,
  splTransferAction,
  splitSolSend,
} from "../../../extension/src/shared/solana-vault";
import { compileV1, V1_COMPUTE_UNITS, V1_LOADED_DATA } from "../../../extension/src/shared/solana-v1";
import {
  TOKEN_ACCOUNT_SIZE,
  closeHopWsol,
  compileSplitSwap,
  compileVaultSwap,
  CASH_MINT,
  feeCharge,
  feeMintDisplay,
  feeMintForSwap,
  PYUSD_MINT,
  USDG_MINT,
  hopRouteInstructions,
  hopSetupInstructions,
  hopSwapInstructions,
  hopVaultLegs,
  innerSwapInstructions,
  jupiterQuotePath,
  rentExemptLamports,
  swapCpiAction,
  swapFeeAccount,
  swapFeeRaw,
  swapNeedsSolHop,
  swapWithdrawLamports,
  vaultPaidAtaOpens,
  withSolUnwrap,
  withoutRepeatedAtaCreates,
  withoutVaultAtaCreates,
  type AtaOpen,
  type JupiterSwapInstructions,
} from "../../../extension/src/shared/solana-swap";
import { DEFAULT_SLIPPAGE_BPS, formatToken, parseDecimal, slippageBpsOf } from "../../../extension/src/shared/solana-ux";
import { displayedSwapFee } from "../../../extension/src/shared/solana-swap";
import { HOLDER_COPY } from "../../../relayer/src/tiers";
import { clusterMeta, getCluster, swapFeeWallet } from "./config";
import { mldsaHybridCreateAllowed, sharedVaultUiAllowed } from "../../../extension/src/shared/solana-net";
import { buildHolderProof, holderSwapFeeBps, peekHolderFeeCache, standardHolderFee, type HolderFee } from "./holder";
import { vaultOverview, type Overview } from "./overview";
import { relayerInfo, relay } from "./relayer";
import { base64ToBytes, concatBytes, rpc, sameBytes, u64 } from "./rpc";
import { signVaultMessage, type VaultKeys } from "../crypto/keys";

const RENT_SYSVAR = "SysvarRent111111111111111111111111111111111";
const FEE_UNCOLLECTED = "This swap cannot collect the Aetherbase fee.";
const FEE_LOOKUP_FAILED = "Could not check the Aetherbase fee account.";

export interface Preview {
  lines: { label: string; value: string }[];
  signatures: string[];
  feePayer: string;
}

async function rentSysvarBytes(): Promise<Uint8Array> {
  const info = await rpc<{ value: { data: [string, string] } | null }>("getAccountInfo", [RENT_SYSVAR, { encoding: "base64" }]);
  if (!info.value?.data?.[0]) throw new Error("could not read rent");
  return base64ToBytes(info.value.data[0]);
}

async function tokenAccountRent(): Promise<bigint> {
  return rentExemptLamports(await rentSysvarBytes(), TOKEN_ACCOUNT_SIZE);
}

async function accountExists(address: string): Promise<boolean> {
  const info = await rpc<{ value: unknown }>("getAccountInfo", [address, { encoding: "base64" }]).catch(() => ({ value: null }));
  return !!info.value;
}

async function lamportsOf(address: string): Promise<bigint> {
  const sol = await rpc<{ value: number }>("getBalance", [address]);
  return BigInt(Math.trunc(sol?.value ?? 0));
}

export async function purseNeedsSeed(purse: Uint8Array): Promise<boolean> {
  const info = await rpc<{ value: { lamports?: number; data?: [string, string] } | null }>("getAccountInfo", [
    b58encode(purse),
    { encoding: "base64" },
  ]);
  if (!info.value) return true;
  const len = info.value.data?.[0] ? atob(info.value.data[0]).length : 0;
  if (len !== 0) throw new Error("The vault purse is not a system account.");
  const rent = await rentSysvarBytes().then((sys) => rentExemptLamports(sys, 0)).catch(() => BigInt(PURSE_RENT));
  return BigInt(info.value.lamports ?? 0) < rent;
}

export async function solPools(vaultAddress: string) {
  const vault = b58decode(vaultAddress);
  const purse = findPursePda(vault).address;
  const [purseLamports, vaultLamports, vaultInfo, sys] = await Promise.all([
    lamportsOf(b58encode(purse)).catch(() => 0n),
    lamportsOf(vaultAddress).catch(() => 0n),
    rpc<{ value: { data?: [string, string] } | null }>("getAccountInfo", [vaultAddress, { encoding: "base64" }]).catch(() => ({ value: null })),
    rentSysvarBytes().catch(() => null),
  ]);
  const purseRent = sys ? rentExemptLamports(sys, 0) : BigInt(PURSE_RENT);
  const vaultDataLen = vaultInfo.value?.data?.[0] ? atob(vaultInfo.value.data[0]).length : VAULT_LEN;
  const vaultRent = sys ? rentExemptLamports(sys, vaultDataLen) : BigInt(VAULT_RENT);
  return {
    purse,
    purseRent,
    vaultFree: vaultLamports > vaultRent ? vaultLamports - vaultRent : 0n,
    purseFree: purseLamports > purseRent ? purseLamports - purseRent : 0n,
  };
}

function heapFor(_data: Uint8Array): number | undefined {
  return undefined;
}

export function solSpendTx(
  feePayer: Uint8Array,
  vault: Uint8Array,
  dest: Uint8Array,
  purse: Uint8Array,
  blockhash: Uint8Array,
  data: Uint8Array,
  seedPurse: boolean,
  fromPurse = true,
  seedLamports = BigInt(PURSE_RENT),
): Uint8Array {
  const system = b58decode(SYSTEM_PROGRAM);
  const program = b58decode(SOLANA_PROGRAM_ID);
  const writable = [vault];
  if (fromPurse) writable.push(purse);
  if (!sameBytes(dest, feePayer) && !writable.some((have) => sameBytes(have, dest))) writable.push(dest);
  const seed = new Uint8Array(12);
  new DataView(seed.buffer).setUint32(0, 2, true);
  new DataView(seed.buffer).setBigUint64(4, seedLamports, true);
  const instructions = fromPurse && seedPurse ? [{ program: system, accounts: [feePayer, purse], data: seed }] : [];
  instructions.push({ program, accounts: fromPurse ? [vault, dest, system, purse] : [vault, dest, system], data });
  const readonly = [system, program].filter((key) => !writable.some((have) => sameBytes(have, key)) && !sameBytes(key, feePayer));
  return compileV1({
    signers: [feePayer],
    writableUnsigned: writable.filter((key) => !sameBytes(key, feePayer)),
    readonlyUnsigned: readonly,
    blockhash,
    instructions,
    computeUnitLimit: V1_COMPUTE_UNITS,
    loadedAccountsDataSizeLimit: V1_LOADED_DATA,
    heapSize: heapFor(data),
  });
}

export function solSpendMany(
  feePayer: Uint8Array,
  vault: Uint8Array,
  dest: Uint8Array,
  purse: Uint8Array,
  blockhash: Uint8Array,
  datas: Uint8Array[],
  fromPurse: boolean[],
  seedPurse: boolean,
  seedLamports = BigInt(PURSE_RENT),
): Uint8Array {
  const system = b58decode(SYSTEM_PROGRAM);
  const program = b58decode(SOLANA_PROGRAM_ID);
  const writable = [vault, purse];
  if (!sameBytes(dest, feePayer) && !writable.some((have) => sameBytes(have, dest))) writable.push(dest);
  const seed = new Uint8Array(12);
  new DataView(seed.buffer).setUint32(0, 2, true);
  new DataView(seed.buffer).setBigUint64(4, seedLamports, true);
  const instructions = seedPurse ? [{ program: system, accounts: [feePayer, purse], data: seed }] : [];
  datas.forEach((data, i) => {
    instructions.push({
      program,
      accounts: fromPurse[i] ? [vault, dest, system, purse] : [vault, dest, system],
      data,
    });
  });
  const readonly = [system, program].filter((key) => !writable.some((have) => sameBytes(have, key)) && !sameBytes(key, feePayer));
  return compileV1({
    signers: [feePayer],
    writableUnsigned: writable.filter((key) => !sameBytes(key, feePayer)),
    readonlyUnsigned: readonly,
    blockhash,
    instructions,
    computeUnitLimit: V1_COMPUTE_UNITS,
    loadedAccountsDataSizeLimit: V1_LOADED_DATA,
    heapSize: heapFor(datas[0] ?? new Uint8Array()),
  });
}

export function splSpendTx(
  feePayer: Uint8Array,
  vault: Uint8Array,
  source: Uint8Array,
  dest: Uint8Array,
  tokenProgram: Uint8Array,
  blockhash: Uint8Array,
  data: Uint8Array,
): Uint8Array {
  const writable = [vault];
  for (const key of [source, dest]) {
    if (!sameBytes(key, feePayer) && !writable.some((have) => sameBytes(have, key))) writable.push(key);
  }
  const readonly = [tokenProgram, b58decode(SOLANA_PROGRAM_ID)].filter(
    (key) => !sameBytes(key, feePayer) && !writable.some((have) => sameBytes(have, key)),
  );
  return compileV1({
    signers: [feePayer],
    writableUnsigned: writable,
    readonlyUnsigned: readonly,
    blockhash,
    instructions: [{ program: b58decode(SOLANA_PROGRAM_ID), accounts: [vault, source, dest, tokenProgram], data }],
    computeUnitLimit: V1_COMPUTE_UNITS,
    loadedAccountsDataSizeLimit: V1_LOADED_DATA,
    heapSize: heapFor(data),
  });
}

function compileOpeningSend(args: {
  feePayer: Uint8Array;
  user: Uint8Array;
  vault: Uint8Array;
  blockhash: Uint8Array;
  rentData: Uint8Array;
  transferData: Uint8Array;
  source: Uint8Array;
  destAta: Uint8Array;
  owner: Uint8Array;
  mint: Uint8Array;
  tokenProgram: Uint8Array;
}): Uint8Array {
  const system = b58decode(SYSTEM_PROGRAM);
  const ata = b58decode("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
  const program = b58decode(SOLANA_PROGRAM_ID);
  return compileV1({
    signers: [args.feePayer, args.user],
    writableUnsigned: [args.vault, args.source, args.destAta],
    readonlyUnsigned: [system, program, ata, args.tokenProgram, args.owner, args.mint].filter(
      (key, i, all) => all.findIndex((item) => sameBytes(item, key)) === i && !sameBytes(key, args.feePayer) && !sameBytes(key, args.user),
    ),
    blockhash: args.blockhash,
    instructions: [
      { program, accounts: [args.vault, args.user, system], data: args.rentData },
      { program: ata, accounts: [args.user, args.destAta, args.owner, args.mint, system, args.tokenProgram], data: Uint8Array.of(1) },
      { program, accounts: [args.vault, args.source, args.destAta, args.tokenProgram], data: args.transferData },
    ],
    computeUnitLimit: V1_COMPUTE_UNITS,
    loadedAccountsDataSizeLimit: V1_LOADED_DATA,
    heapSize: heapFor(args.transferData),
  });
}

export async function compileSigned(
  keys: VaultKeys,
  ixs: { nonce: bigint; action: Uint8Array; tag?: number }[],
  signUser: boolean,
  compile: (ctx: { feePayer: Uint8Array; user: Uint8Array; blockhash: Uint8Array; datas: Uint8Array[] }) => Uint8Array,
): Promise<Uint8Array> {
  const [genesis, block, info, slot] = await Promise.all([
    rpc<string>("getGenesisHash", []),
    rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }]),
    relayerInfo(),
    rpc<number>("getSlot", [{ commitment: "confirmed" }]),
  ]);
  if (sharedVaultUiAllowed(getCluster())) await refuseDirectWhenShared(rpc, keys.vault, ixs.map((ix) => ix.tag ?? 1));
  const expiry = expiryFor(BigInt(slot));
  const program = b58decode(SOLANA_PROGRAM_ID);
  const clusterId = b58decode(genesis);
  const datas: Uint8Array[] = [];
  for (const ix of ixs) {
    const tag = ix.tag ?? 1;
    const message = spendMessageV2(program, clusterId, keys.vault, tag, ix.nonce, expiry, ix.action);
    const scheme = await vaultScheme(keys.address);
    const signed = signVaultMessage(keys, message, scheme);
    if (scheme === "falcon" && signed.falcon.length !== FALCON_SIG) throw new Error("bad falcon signature");
    if (scheme === "mldsa" && signed.falcon.length !== MLDSA_SIG_LEN) throw new Error("bad ML-DSA signature");
    datas.push(
      scheme === "mldsa"
        ? spendInstruction(tag, ix.nonce, expiry, ix.action, { scheme: "mldsa", pqSig: signed.falcon })
        : spendInstruction(tag, ix.nonce, expiry, ix.action, { scheme: "falcon", edSig: signed.edSig, pqSig: signed.falcon }),
    );
  }
  const feePayer = b58decode(info.feePayer);
  let bytes = compile({ feePayer, user: keys.edPublic, blockhash: b58decode(block.value.blockhash), datas });
  if (signUser && !sameBytes(keys.edPublic, feePayer)) {
    const messageLen = bytes.length - bytes[1]! * 64;
    bytes = bytes.slice();
    bytes.set(signEd25519(bytes.subarray(0, messageLen), keys.edSecret), messageLen + 64);
  }
  return bytes;
}

async function vaultScheme(address: string): Promise<"falcon" | "mldsa"> {
  const info = await rpc<{ value: { data?: [string, string] } | null }>("getAccountInfo", [address, { encoding: "base64" }]).catch(() => ({ value: null }));
  const raw = info.value?.data?.[0] ? base64ToBytes(info.value.data[0]) : null;
  return schemeOfVault(raw);
}

export async function createVault(keys: VaultKeys, scheme: "falcon" | "mldsa" = "falcon", flag = false): Promise<{ preview: Preview; signature: string }> {
  if (scheme === "mldsa") {
    const net = getCluster();
    if (net === "mainnet-beta") throw new Error("Extra-strong signatures are only available on the test network.");
    if (!mldsaHybridCreateAllowed(flag, net)) {
      throw new Error("Turn on extra-strong signatures in settings, and switch to the test network, to create this vault.");
    }
  }
  const program = b58decode(SOLANA_PROGRAM_ID);
  const pq = scheme === "mldsa" ? keys.mldsaPublic : keys.falconPublic;
  const lamports = BigInt(scheme === "mldsa" ? VAULT_RENT_MLDSA : VAULT_RENT);
  const rentSol = `${(Number(lamports) / 1e9).toFixed(6).replace(/0+$/, "").replace(/\.$/, "")} SOL`;
  // Pure ML-DSA PDA is derived from the ML-DSA public key, not the Ed25519 identity.
  const vault = scheme === "mldsa" ? findVaultPda(mldsaVaultId(keys.mldsaPublic)).address : keys.vault;
  const data = scheme === "mldsa"
    ? initMldsaInstruction(pq, 0n, lamports)
    : (() => {
      const message = initMessage(program, keys.edPublic, pq, 0n, lamports);
      const edSig = signEd25519(message, keys.edSecret);
      return concatBytes(Uint8Array.of(0), keys.edPublic, pq, u64(0n), u64(lamports), edSig);
    })();
  const info = await relayerInfo();
  const blockhash = await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "confirmed" }]);
  const feePayer = b58decode(info.feePayer);
  const system = b58decode(SYSTEM_PROGRAM);
  const rentPayer = scheme === "mldsa" ? keys.edPublic : feePayer;
  const instructions = [{ program, accounts: [rentPayer, vault, system], data }];
  if (scheme === "mldsa") {
    for (let i = 0; i < 3; i++) {
      instructions.push({ program, accounts: [vault], data: Uint8Array.of(8) });
    }
  }
  const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((byte, i) => byte === b[i]);
  const bytes = compileV1({
    signers: scheme === "mldsa" ? [feePayer, rentPayer] : [feePayer],
    writableUnsigned: [vault].filter((key) => !same(key, rentPayer)),
    readonlyUnsigned: [system, program].filter((key) => !same(key, feePayer) && !same(key, rentPayer)),
    blockhash: b58decode(blockhash.value.blockhash),
    instructions,
    computeUnitLimit: V1_COMPUTE_UNITS,
    loadedAccountsDataSizeLimit: scheme === "mldsa" ? 2 * 1024 * 1024 : V1_LOADED_DATA,
  });
  if (scheme === "mldsa") {
    const sigs = bytes[1]!;
    const messageLen = bytes.length - sigs * 64;
    bytes.set(signEd25519(bytes.subarray(0, messageLen), keys.edSecret), messageLen + 64);
  }
  const signature = await relay(bytes, buildHolderProof(keys));
  return {
    preview: {
      lines: [
        { label: "Action", value: scheme === "mldsa" ? "Create the vault" : "Create the vault (legacy)" },
        { label: "Scheme", value: scheme === "mldsa" ? "ML-DSA-44" : "Falcon-512" },
        {
          label: "Rent",
          value: scheme === "mldsa"
            ? `You pay ${rentSol} of network rent to hold this vault (returned if you close it later). The relayer will not cover it.`
            : `${rentSol}, paid by the relayer`,
        },
        {
          label: "Signatures",
          value: scheme === "mldsa"
            ? "Extra-strong signature only. The network fee payer is separate."
            : "Ed25519 now. Falcon is required on the first spend.",
        },
      ],
      signatures: scheme === "mldsa" ? ["ML-DSA-44"] : ["Ed25519"],
      feePayer: scheme === "mldsa" ? "Relayer submits this. You pay the vault rent." : "Relayer submits this and covers the rent",
    },
    signature,
  };
}

export async function prepareVaultSend(keys: VaultKeys, to: string, amount: string, mint = "SOL"): Promise<{ preview: Preview; bytes: Uint8Array }> {
  const overview = await vaultOverview(keys.address);
  if (!overview.exists) throw new Error("this vault is not on chain yet");
  let dest: Uint8Array;
  try {
    dest = b58decode(to.trim());
  } catch {
    throw new Error("that is not a Solana address");
  }
  if (dest.length !== 32) throw new Error("that is not a Solana address");
  if (to.trim() === overview.address) throw new Error("This is your own vault.");
  const sendingSol = !mint || mint === "SOL";
  const nonce = BigInt(overview.nonce);
  let preview: Preview;
  let bytes: Uint8Array;

  if (sendingSol) {
    const lamports = parseDecimal(amount, 9);
    if (lamports == null) throw new Error(amount.trim() ? "Use at most 9 decimal places." : "enter an amount");
    if (lamports <= 0n) throw new Error("enter an amount");
    const balance = BigInt(overview.sol || "0");
    if (lamports > balance) throw new Error("Not enough SOL.");
    const pools = await solPools(overview.address);
    const parts = splitSolSend(lamports, pools.vaultFree, pools.purseFree);
    if (!parts) throw new Error("Not enough SOL.");
    const seedPurse = parts.some((part) => part.fromPurse) && (await purseNeedsSeed(pools.purse));
    const ixs = parts.map((part, i) => ({ nonce: nonce + BigInt(i), action: solTransferAction(dest, part.amount) }));
    bytes = await compileSigned(keys, ixs, false, ({ feePayer, blockhash, datas }) => {
      if (parts.length > 1) {
        return solSpendMany(feePayer, keys.vault, dest, pools.purse, blockhash, datas, parts.map((part) => part.fromPurse), seedPurse, pools.purseRent);
      }
      return solSpendTx(
        feePayer,
        keys.vault,
        dest,
        pools.purse,
        blockhash,
        datas[0]!,
        seedPurse,
        parts[0]?.fromPurse ?? true,
        pools.purseRent,
      );
    });
    preview = {
      lines: [
        { label: "Amount", value: `${formatToken(lamports, 9, 9)} SOL` },
        { label: "To", value: to.trim() },
        { label: "Network fee", value: "Paid by the relayer" },
        { label: "Balance after", value: `${formatToken(balance - lamports, 9, 9)} SOL` },
        { label: "Signatures", value: "Ed25519 + Falcon-512" },
      ],
      signatures: ["Ed25519", "Falcon-512"],
      feePayer: "Relayer submits this",
    };
  } else {
    const token = overview.tokens.find((row) => row.mint === mint);
    if (!token) throw new Error("This vault does not hold that token.");
    const raw = parseDecimal(amount, token.decimals);
    if (raw == null) throw new Error(amount.trim() ? `Use at most ${token.decimals} decimal places.` : "enter an amount");
    if (raw <= 0n) throw new Error("enter an amount");
    if (raw > BigInt(token.amount)) throw new Error(`Not enough ${token.symbol} for this send.`);
    const mintInfo = await rpc<{ value: { owner?: string } | null }>("getAccountInfo", [mint, { encoding: "jsonParsed" }]).catch(() => ({ value: null }));
    const tokenProgramId = mintInfo.value?.owner === TOKEN_2022_PROGRAM ? TOKEN_2022_PROGRAM : TOKEN_PROGRAM;
    const program = b58decode(tokenProgramId);
    const source = associatedTokenAddress(keys.vault, b58decode(mint), program);
    const destAta = associatedTokenAddress(dest, b58decode(mint), program);
    const openAta = !(await accountExists(b58encode(destAta)));
    const ataRent = openAta ? await tokenAccountRent() : 0n;
    if (openAta && BigInt(overview.sol || "0") < ataRent) {
      throw new Error(`Opening the recipient's token account needs ${formatToken(ataRent, 9, 9)} SOL in the vault for rent.`);
    }
    const action = splTransferAction(program, source, destAta, raw);
    const rentAction = openAta ? solTransferAction(keys.edPublic, ataRent) : null;
    bytes = await compileSigned(
      keys,
      rentAction ? [{ nonce, action: rentAction }, { nonce: nonce + 1n, action }] : [{ nonce, action }],
      openAta,
      ({ feePayer, user, blockhash, datas }) => {
        if (openAta) {
          return compileOpeningSend({
            feePayer,
            user,
            vault: keys.vault,
            blockhash,
            rentData: datas[0]!,
            transferData: datas[1]!,
            source,
            destAta,
            owner: dest,
            mint: b58decode(mint),
            tokenProgram: program,
          });
        }
        return splSpendTx(feePayer, keys.vault, source, destAta, program, blockhash, datas[0]!);
      },
    );
    preview = {
      lines: [
        { label: "Amount", value: `${formatToken(raw, token.decimals, token.decimals)} ${token.symbol}` },
        { label: "To", value: to.trim() },
        { label: "Network fee", value: "Paid by the relayer" },
        { label: "Signatures", value: "Ed25519 + Falcon-512" },
        ...(openAta ? [{ label: "Token account rent", value: `${formatToken(ataRent, 9, 9)} SOL from the vault` }] : []),
      ],
      signatures: ["Ed25519", "Falcon-512"],
      feePayer: "Relayer submits this",
    };
  }

  return { preview, bytes };
}

export async function sendFromVault(keys: VaultKeys, to: string, amount: string, mint = "SOL"): Promise<{ preview: Preview; signature: string }> {
  const prepared = await prepareVaultSend(keys, to, amount, mint);
  const signature = await relay(prepared.bytes, buildHolderProof(keys));
  return { preview: prepared.preview, signature };
}

interface JupiterQuoteBody {
  inAmount: string;
  outAmount: string;
  otherAmountThreshold?: string;
  priceImpactPct?: string | number;
  routePlan?: unknown[];
  platformFee?: { amount?: string; feeBps?: number } | null;
  inputMint?: string;
  outputMint?: string;
}

async function fetchJupiterQuote(url: string): Promise<JupiterQuoteBody> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 12_000);
  try {
    const res = await fetch(url, {
      headers: { Accept: "application/json" },
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error("Jupiter did not return a quote");
    const body = (await res.json()) as JupiterQuoteBody;
    if (!body || !/^[0-9]+$/.test(String(body.outAmount ?? "")) || body.outAmount === "0") {
      throw new Error("Jupiter did not return a quote");
    }
    return body;
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") throw new Error("The swap quote timed out. Try again.");
    throw error instanceof Error ? error : new Error("Jupiter did not return a quote");
  } finally {
    clearTimeout(timer);
  }
}

async function fetchQuoteWithFallback(base: string, path: string, widePath: string): Promise<JupiterQuoteBody> {
  try {
    return await fetchJupiterQuote(`${base}${path}`);
  } catch (first) {
    try {
      return await fetchJupiterQuote(`${base}${widePath}`);
    } catch {
      throw first instanceof Error ? first : new Error("Jupiter did not return a quote");
    }
  }
}

export const FEE_ACCOUNT_CACHE_MS = 5 * 60_000;

export interface FeeAccountState {
  tokenProgram: string;
  ataExists: boolean;
  decimals: number | undefined;
}

const feeAccountCache = new Map<string, { at: number; value: FeeAccountState }>();

const TOKEN_2022_FEE_MINTS = new Set([PYUSD_MINT, CASH_MINT, USDG_MINT]);

export function clearFeeAccountCache(): void {
  feeAccountCache.clear();
}

function knownFeeProgram(mint: string): { tokenProgram: string; decimals: number } | null {
  const known = feeMintDisplay(mint);
  if (!known) return null;
  return {
    tokenProgram: TOKEN_2022_FEE_MINTS.has(mint) ? TOKEN_2022_PROGRAM : TOKEN_PROGRAM,
    decimals: known.decimals,
  };
}

async function readAta(feeWallet: string, mint: string, tokenProgram: string): Promise<boolean> {
  const account = swapFeeAccount(feeWallet, mint, tokenProgram);
  const ata = await rpc<{ value: { owner?: string } | null }>("getAccountInfo", [account, { encoding: "base64" }]);
  return !!ata.value && ata.value.owner === tokenProgram;
}

/** Fee-wallet token-account lookup. Known base tokens skip the mint account read. Cached for 5 minutes. */
export async function feeAccountState(feeWallet: string, mint: string): Promise<FeeAccountState> {
  const key = `${feeWallet}:${mint}`;
  const cached = feeAccountCache.get(key);
  if (cached && Date.now() - cached.at < FEE_ACCOUNT_CACHE_MS) return cached.value;
  try {
    const known = knownFeeProgram(mint);
    let tokenProgram = known?.tokenProgram ?? "";
    let decimals: number | undefined = known?.decimals;
    if (!known) {
      const mintInfo = await rpc<{ value: { owner?: string; data?: { parsed?: { info?: { decimals?: number } } } } | null }>("getAccountInfo", [
        mint,
        { encoding: "jsonParsed" },
      ]);
      tokenProgram = mintInfo.value?.owner ?? "";
      decimals = mintInfo.value?.data?.parsed?.info?.decimals ?? feeMintDisplay(mint)?.decimals;
    }
    if (tokenProgram !== TOKEN_PROGRAM && tokenProgram !== TOKEN_2022_PROGRAM) {
      const miss = { tokenProgram, ataExists: false, decimals };
      feeAccountCache.set(key, { at: Date.now(), value: miss });
      return miss;
    }
    const value = { tokenProgram, ataExists: await readAta(feeWallet, mint, tokenProgram), decimals };
    feeAccountCache.set(key, { at: Date.now(), value });
    return value;
  } catch {
    throw new Error(FEE_LOOKUP_FAILED);
  }
}

async function chargedFee(feeWallet: string, inputMint: string, outputMint: string, bps: number) {
  const picked = feeMintForSwap(inputMint, outputMint);
  if (!picked || !feeWallet) throw new Error(FEE_UNCOLLECTED);
  const looked = await feeAccountState(feeWallet, picked.mint);
  const charge = feeCharge({
    inputMint,
    outputMint,
    feeWallet,
    tokenProgram: looked.tokenProgram,
    ataExists: looked.ataExists,
  });
  const display = feeMintDisplay(picked.mint, looked.decimals);
  if (!looked.ataExists) throw new Error(FEE_UNCOLLECTED);
  if (!charge || !display || bps <= 0) throw new Error(FEE_UNCOLLECTED);
  return { picked, looked, charge, display };
}

async function quoteHopPair(base: string, inputMint: string, outputMint: string, amount: string, bps: number, version: "V2" | null, slip: number) {
  const once = async (direct: boolean) => {
    const first = await fetchJupiterQuote(`${base}${jupiterQuotePath(inputMint, WSOL, amount, bps, version, slip, undefined, 32, direct)}`);
    if (!/^[0-9]+$/.test(first.outAmount) || first.outAmount === "0") throw new Error("Jupiter did not return a quote");
    const second = await fetchJupiterQuote(`${base}${jupiterQuotePath(WSOL, outputMint, first.outAmount, 0, null, slip, undefined, 32, direct)}`);
    return { first, second };
  };
  try {
    return await once(true);
  } catch {
    return await once(false);
  }
}

export interface SwapQuote extends JupiterQuoteBody {
  holderTier?: string;
  actionsFree?: boolean;
  hop?: { first: JupiterQuoteBody; second: JupiterQuoteBody; feeAccount: string };
  aetherFee: {
    bps: number;
    amount: string;
    mint: string;
    account: string;
    symbol: string;
    decimals: number;
    side: "input" | "output";
  } | null;
}

async function assembleJupiterQuote(
  jupiter: string,
  tier: HolderFee,
  inputMint: string,
  outputMint: string,
  amount: string,
  slip: number,
): Promise<SwapQuote> {
  const hop = tier.bps > 0 && swapNeedsSolHop(inputMint, outputMint);
  if (hop) {
    const feeWallet = swapFeeWallet();
    const fee = await chargedFee(feeWallet, WSOL, WSOL, tier.bps);
    const { first, second } = await quoteHopPair(jupiter, inputMint, outputMint, amount, tier.bps, fee.charge.instructionVersion, slip);
    const feeAmount = swapFeeRaw(first.outAmount, first.platformFee?.amount, tier.bps, "output");
    return {
      ...second,
      inputMint,
      outputMint,
      inAmount: first.inAmount,
      outAmount: second.outAmount,
      otherAmountThreshold: second.otherAmountThreshold,
      priceImpactPct: first.priceImpactPct,
      routePlan: [...(first.routePlan ?? []), ...(second.routePlan ?? [])],
      platformFee: first.platformFee,
      holderTier: tier.tierShort,
      actionsFree: tier.actionsFree,
      hop: { first, second, feeAccount: fee.charge.account },
      aetherFee: {
        bps: tier.bps,
        amount: feeAmount,
        mint: WSOL,
        account: fee.charge.account,
        symbol: "SOL",
        decimals: 9,
        side: "output",
      },
    };
  }
  const feeWallet = tier.bps > 0 ? swapFeeWallet() : "";
  const picked = tier.bps > 0 ? feeMintForSwap(inputMint, outputMint) : null;
  const fee = picked && feeWallet ? await chargedFee(feeWallet, inputMint, outputMint, tier.bps) : null;
  const quoteBps = tier.bps === 0 ? 0 : fee ? tier.bps : null;
  const version = quoteBps && quoteBps > 0 ? fee?.charge.instructionVersion : null;
  const path = jupiterQuotePath(inputMint, outputMint, amount, quoteBps, version, slip);
  const wide = jupiterQuotePath(inputMint, outputMint, amount, quoteBps, version, slip, undefined, 32, false);
  const quote = await fetchQuoteWithFallback(jupiter, path, wide);
  if (quoteBps == null || !fee) return { ...quote, aetherFee: null, holderTier: tier.tierShort, actionsFree: tier.actionsFree };
  const basis = fee.picked.side === "input" ? quote.inAmount : quote.outAmount;
  const reported = fee.picked.side === "output" ? quote.platformFee?.amount : undefined;
  return {
    ...quote,
    holderTier: tier.tierShort,
    actionsFree: tier.actionsFree,
    aetherFee: {
      bps: quoteBps,
      amount: quoteBps === 0 ? "0" : swapFeeRaw(basis, reported, quoteBps, fee.picked.side),
      mint: fee.picked.mint,
      account: quoteBps > 0 ? fee.charge.account : "",
      symbol: fee.display.symbol,
      decimals: fee.display.decimals,
      side: fee.picked.side,
    },
  };
}

export async function jupiterQuote(
  keys: VaultKeys | null,
  inputMint: string,
  outputMint: string,
  amount: string,
  slippageBps = DEFAULT_SLIPPAGE_BPS,
  opts?: { accurateFee?: boolean },
): Promise<SwapQuote> {
  const meta = clusterMeta();
  if (!meta.jupiter) throw new Error("Jupiter quotes run on Solana mainnet");
  const slip = slippageBpsOf(slippageBps);
  const jupiter = meta.jupiter;
  if (opts?.accurateFee) {
    const tier = await holderSwapFeeBps(keys);
    return assembleJupiterQuote(jupiter, tier, inputMint, outputMint, amount, slip);
  }
  const cached = peekHolderFeeCache(keys);
  if (cached) return assembleJupiterQuote(jupiter, cached, inputMint, outputMint, amount, slip);

  const fallback = standardHolderFee();
  const holderP = holderSwapFeeBps(keys);
  const quoteP = assembleJupiterQuote(jupiter, fallback, inputMint, outputMint, amount, slip);
  const first = await Promise.race([
    holderP.then((tier) => ({ type: "holder" as const, tier })),
    quoteP.then((quote) => ({ type: "quote" as const, quote })),
  ]);
  if (first.type === "holder") {
    if (first.tier.bps === fallback.bps) return quoteP;
    return assembleJupiterQuote(jupiter, first.tier, inputMint, outputMint, amount, slip);
  }
  const settled = peekHolderFeeCache(keys);
  if (settled && settled.bps !== fallback.bps) {
    return assembleJupiterQuote(jupiter, settled, inputMint, outputMint, amount, slip);
  }
  void holderP;
  return first.quote;
}

async function fetchRoute(jupiter: string, body: Record<string, unknown>): Promise<JupiterSwapInstructions> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 12_000);
  try {
    const ixRes = await fetch(`${jupiter}/swap/v1/swap-instructions`, {
      method: "POST",
      headers: { "content-type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    if (!ixRes.ok) throw new Error("Jupiter did not return a route for this pair.");
    return (await ixRes.json()) as JupiterSwapInstructions;
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") throw new Error("Jupiter did not return a route for this pair.");
    throw error instanceof Error ? error : new Error("Jupiter did not return a route for this pair.");
  } finally {
    clearTimeout(timer);
  }
}

export async function prepareVaultSwap(
  keys: VaultKeys,
  amount: string,
  payMint: string,
  receiveMint: string,
  slippageBps = DEFAULT_SLIPPAGE_BPS,
): Promise<{ preview: Preview; bytes: Uint8Array; quote: SwapQuote }> {
  const meta = clusterMeta();
  if (!meta.jupiter) throw new Error("Swaps run on Solana mainnet");
  const overview = await vaultOverview(keys.address);
  if (!overview.exists) throw new Error("this vault is not on chain yet");
  const inputMint = !payMint || payMint === "SOL" ? WSOL : payMint;
  const outputMint = receiveMint === "SOL" ? WSOL : receiveMint || meta.usdc;
  const decimals = inputMint === WSOL ? 9 : (overview.tokens.find((row) => row.mint === inputMint)?.decimals ?? 6);
  const raw = parseDecimal(amount, decimals);
  if (raw == null || raw <= 0n) throw new Error("enter an amount");
  if (inputMint === WSOL && raw > BigInt(overview.sol || "0")) throw new Error("Not enough SOL. Max leaves the vault account its rent.");
  if (inputMint !== WSOL) {
    const token = overview.tokens.find((row) => row.mint === inputMint);
    if (!token || raw > BigInt(token.amount)) throw new Error("Not enough of that token for this swap.");
  }
  const quote = await jupiterQuote(keys, inputMint, outputMint, raw.toString(), slippageBps, { accurateFee: true });
  const { aetherFee, actionsFree, holderTier, hop, ...quoteResponse } = quote;
  const nonce = BigInt(overview.nonce);

  let bytes: Uint8Array;
  if (inputMint === WSOL) {
    const output = b58decode(outputMint);
    const destination = associatedTokenAddress(keys.vault, output);
    const ixBody: Record<string, unknown> = {
      quoteResponse,
      userPublicKey: b58encode(keys.edPublic),
      destinationTokenAccount: b58encode(destination),
      wrapAndUnwrapSol: true,
      dynamicComputeUnitLimit: false,
      skipUserAccountsRpcCalls: true,
    };
    if (aetherFee?.account) ixBody.feeAccount = aetherFee.account;
    const route = await fetchRoute(meta.jupiter, ixBody);
    const inner = innerSwapInstructions(route);
    const userAta = associatedTokenAddress(keys.edPublic, output);
    const wsolAta = associatedTokenAddress(keys.edPublic, b58decode(WSOL));
    const [rent, vaultAta, userAtaExists, wsolExists] = await Promise.all([
      tokenAccountRent(),
      accountExists(b58encode(destination)),
      accountExists(b58encode(userAta)),
      accountExists(b58encode(wsolAta)),
    ]);
    const plan = swapWithdrawLamports({
      input: raw,
      rent,
      vaultAtaExists: vaultAta,
      userAtaExists,
      wsolAtaExists: wsolExists,
    });
    const pools = await solPools(overview.address);
    const needSweep = pools.purseFree < plan.withdraw && pools.vaultFree > 0n;
    const action = solTransferAction(keys.edPublic, plan.withdraw);
    bytes = await compileSigned(
      keys,
      needSweep ? [{ nonce, action: solTransferAction(keys.vault, 0n) }, { nonce: nonce + 1n, action }] : [{ nonce, action }],
      true,
      ({ feePayer, user, blockhash, datas }) =>
        compileSplitSwap({
          feePayer,
          user,
          vault: keys.vault,
          blockhash,
          withdrawData: datas[datas.length - 1]!,
          outputMint: output,
          inner,
          closeUserAta: true,
          sweepLamports: 0n,
          purse: pools.purse,
          sweepData: needSweep ? datas[0] : undefined,
        }),
    );
  } else {
    const destination = associatedTokenAddress(keys.vault, b58decode(outputMint), b58decode(TOKEN_PROGRAM));
    let inner: ReturnType<typeof innerSwapInstructions>;
    let hopLegs: ReturnType<typeof innerSwapInstructions>[] | null = null;
    if (hop) {
      const wsolAta = associatedTokenAddress(keys.vault, b58decode(WSOL));
      const firstRoute = await fetchRoute(meta.jupiter, {
        quoteResponse: hop.first,
        userPublicKey: overview.address,
        destinationTokenAccount: b58encode(wsolAta),
        wrapAndUnwrapSol: false,
        dynamicComputeUnitLimit: false,
        skipUserAccountsRpcCalls: true,
        feeAccount: hop.feeAccount,
      });
      const secondRoute = await fetchRoute(meta.jupiter, {
        quoteResponse: hop.second,
        userPublicKey: overview.address,
        destinationTokenAccount: b58encode(destination),
        wrapAndUnwrapSol: false,
        dynamicComputeUnitLimit: false,
        skipUserAccountsRpcCalls: true,
        useTokenLedger: true,
      });
      if (!secondRoute.tokenLedgerInstruction) throw new Error("Jupiter did not return a route for this pair.");
      const openedWsol = !(await accountExists(b58encode(wsolAta)));
      const close = openedWsol ? closeHopWsol(overview.address, overview.address) : null;
      const firstSetup = hopSetupInstructions(firstRoute);
      const firstSwap = hopSwapInstructions(firstRoute);
      const secondSwap = withoutRepeatedAtaCreates([...firstSetup, ...firstSwap], hopRouteInstructions(secondRoute));
      inner = [...firstSetup, secondRoute.tokenLedgerInstruction, ...firstSwap, ...secondSwap, ...(close ? [close] : [])];
      hopLegs = hopVaultLegs(
        withoutVaultAtaCreates(overview.address, firstSetup),
        secondRoute.tokenLedgerInstruction,
        withoutVaultAtaCreates(overview.address, firstSwap),
        withoutVaultAtaCreates(overview.address, secondSwap),
        close,
      );
    } else {
      const ixBody: Record<string, unknown> = {
        quoteResponse,
        userPublicKey: overview.address,
        destinationTokenAccount: b58encode(destination),
        wrapAndUnwrapSol: false,
        dynamicComputeUnitLimit: false,
        skipUserAccountsRpcCalls: true,
      };
      if (aetherFee?.account) ixBody.feeAccount = aetherFee.account;
      const route = await fetchRoute(meta.jupiter, ixBody);
      inner = innerSwapInstructions(route);
      if (outputMint === WSOL) inner = withSolUnwrap(overview.address, inner);
    }
    const routeLegs = (hopLegs ?? [inner]).map((leg) => withoutVaultAtaCreates(overview.address, leg));
    const missing: AtaOpen[] = [];
    for (const open of vaultPaidAtaOpens(overview.address, inner)) {
      if (await accountExists(open.ata)) continue;
      missing.push({
        ata: b58decode(open.ata),
        owner: b58decode(open.owner),
        mint: b58decode(open.mint),
        tokenProgram: b58decode(open.tokenProgram),
      });
    }
    const ataRent = missing.length ? await tokenAccountRent() : 0n;
    const rentTotal = ataRent * BigInt(missing.length);
    const pools = missing.length ? await solPools(overview.address) : null;
    const needSweep = !!pools && pools.purseFree < rentTotal && pools.vaultFree > 0n;
    let nextNonce = nonce;
    const swapIxs: { nonce: bigint; action: Uint8Array }[] = [];
    if (needSweep) {
      swapIxs.push({ nonce: nextNonce, action: solTransferAction(keys.vault, 0n) });
      nextNonce += 1n;
    }
    if (missing.length) {
      swapIxs.push({ nonce: nextNonce, action: solTransferAction(keys.edPublic, rentTotal) });
      nextNonce += 1n;
    }
    for (const leg of routeLegs) {
      swapIxs.push({ nonce: nextNonce, action: swapCpiAction(keys.vault, leg) });
      nextNonce += 1n;
    }
    bytes = await compileSigned(keys, swapIxs, missing.length > 0, ({ feePayer, user, blockhash, datas }) => {
      const spendAt = datas.length - routeLegs.length;
      return compileVaultSwap({
        feePayer,
        vault: keys.vault,
        blockhash,
        spendData: datas[spendAt]!,
        inner: routeLegs[0]!,
        lookups: [],
        user,
        rentData: missing.length ? datas[needSweep ? 1 : 0] : undefined,
        opens: missing,
        purse: missing.length ? pools!.purse : undefined,
        sweepData: needSweep ? datas[0] : undefined,
        follow: routeLegs[1] ? { spendData: datas[spendAt + 1]!, inner: routeLegs[1] } : undefined,
      });
    });
  }

  const feeLine = displayedSwapFee(!!actionsFree, aetherFee);
  const inSymbol = inputMint === WSOL ? "SOL" : (overview.tokens.find((row) => row.mint === inputMint)?.symbol ?? "token");
  const outSymbol = outputMint === WSOL ? "SOL" : outputMint === meta.usdc ? "USDC" : "token";
  const outDecimals = outputMint === WSOL ? 9 : 6;
  const preview: Preview = {
    lines: [
      { label: "You pay", value: `${formatToken(raw, decimals, decimals)} ${inSymbol}` },
      { label: "You receive", value: `${formatToken(BigInt(quote.outAmount), outDecimals, outDecimals)} ${outSymbol}` },
      ...(feeLine ? [feeLine] : []),
      ...(holderTier ? [{ label: HOLDER_COPY.yourTier, value: holderTier }] : []),
      { label: "Network fee", value: "Paid by the relayer" },
      { label: "Signatures", value: "Ed25519 + Falcon-512" },
    ],
    signatures: ["Ed25519", "Falcon-512"],
    feePayer: "Relayer submits this",
  };
  return { preview, bytes, quote };
}

export async function swapFromVault(
  keys: VaultKeys,
  amount: string,
  payMint: string,
  receiveMint: string,
  slippageBps = DEFAULT_SLIPPAGE_BPS,
): Promise<{ preview: Preview; signature: string; quote: SwapQuote }> {
  const prepared = await prepareVaultSwap(keys, amount, payMint, receiveMint, slippageBps);
  const signature = await relay(prepared.bytes, buildHolderProof(keys));
  return { preview: prepared.preview, signature, quote: prepared.quote };
}

export function feePreviewLine(quote: SwapQuote | null): { label: string; value: string } | null {
  if (!quote) return null;
  return displayedSwapFee(!!quote.actionsFree, quote.aetherFee);
}

export type { Overview };
