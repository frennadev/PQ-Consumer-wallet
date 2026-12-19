// Pre-sign preview against the mainnet vault program. Simulation only: nothing is sent.
// Each run makes a throwaway vault, creates and funds it inside the simulated transaction from
// accounts that hold the money on chain (signatures are not checked), then runs the app's request
// through the same wrap the wallet sends. Skipped unless PQ_V1_SIMULATE=1. PQ_SIM_RPC points it
// at another relayer.
import { describe, expect, it } from "vitest";
import { ed25519 } from "@noble/curves/ed25519";
import { falconKeygen, falconSign, padFalconSignature } from "@pq-vault/kit";
import { parseDappTransaction, payWithPurse, readDappTransaction, routeAtaOpens, type ParsedIx } from "../src/shared/solana-dapp.js";
import { ATA_PROGRAM, SOLANA_PROGRAM_ID, SYSTEM_PROGRAM, TOKEN_PROGRAM, WSOL } from "../src/shared/solana-net.js";
import { parseWithTables, previewWrapped, type PreviewCall } from "../src/shared/solana-preview-run.js";
import type { SignPreview } from "../src/shared/solana-preview.js";
import { compileDappWrap, swapCpiAction } from "../src/shared/solana-swap.js";
import { compileLegacy } from "../src/shared/solana-tx.js";
import { V1_COMPUTE_UNITS, compileV1 } from "../src/shared/solana-v1.js";
import { PURSE_RENT, associatedTokenAddress, b58decode, b58encode, expiryFor, findPursePda, findVaultPda, initMessage, solTransferAction, spendMessageV2, splTransferAction, splitSolSend } from "../src/shared/solana-vault.js";

const RPC = process.env.PQ_SIM_RPC || "https://aether-relayer.onrender.com/v1/rpc";
const FEE_PAYER = b58decode("D5661mMz9jxv93g22qDXLiELeCkf57EdgXfyYM2QaGpG");
const FUNDER = b58decode("9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM");
const USDC = b58decode("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
const system = b58decode(SYSTEM_PROGRAM);
const token = b58decode(TOKEN_PROGRAM);
const program = b58decode(SOLANA_PROGRAM_ID);
const stranger = ed25519.getPublicKey(new Uint8Array(32).fill(77));
const VAULT_FUNDS = 50_000_000n;
const USDC_FUNDS = 20_000_000n;

const call: PreviewCall = async (method, params) => {
  const res = await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const body = await res.json() as { result?: unknown; error?: { message?: string } };
  if (body.error || body.result === undefined) throw new Error(`${method}: ${body.error?.message || res.status}`);
  return body.result as never;
};

const concat = (...parts: Uint8Array[]) => Uint8Array.from(parts.flatMap((part) => [...part]));
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
const key = (bytes: Uint8Array) => b58encode(bytes);
function u64(n: bigint): Uint8Array {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, n, true);
  return out;
}
const transfer = (lamports: bigint) => concat(Uint8Array.of(2, 0, 0, 0), u64(lamports));
const ix = (programId: Uint8Array, accounts: [Uint8Array, boolean?][], data: Uint8Array): ParsedIx =>
  ({ program: programId, accounts: accounts.map(([k, writable]) => ({ key: k, writable: !!writable, signer: false })), data });

function pack(instructions: ParsedIx[], blockhash: Uint8Array): Uint8Array {
  const writable = new Map<string, Uint8Array>();
  const readonly = new Map<string, Uint8Array>();
  const signers = [FEE_PAYER, FUNDER];
  for (const item of instructions) {
    readonly.set(key(item.program), item.program);
    for (const account of item.accounts) (account.writable ? writable : readonly).set(key(account.key), account.key);
  }
  const isSigner = (k: Uint8Array) => signers.some((s) => key(s) === key(k));
  return compileV1({
    signers,
    writableUnsigned: [...writable.values()].filter((k) => !isSigner(k)),
    readonlyUnsigned: [...readonly.values()].filter((k) => !isSigner(k) && !writable.has(key(k))),
    blockhash,
    instructions: instructions.map((item) => ({ program: item.program, accounts: item.accounts.map((a) => a.key), data: item.data })),
    computeUnitLimit: V1_COMPUTE_UNITS,
    loadedAccountsDataSizeLimit: 8 * 1024 * 1024,
  });
}

/** `purseFunds` of the SOL starts in the purse. At zero the purse does not exist yet. */
async function wallet(purseFunds = 0n) {
  const inPurse = purseFunds > 0n;
  const secret = ed25519.utils.randomPrivateKey();
  const identity = ed25519.getPublicKey(secret);
  const falcon = falconKeygen(crypto.getRandomValues(new Uint8Array(48)));
  const vault = findVaultPda(identity, program).address;
  const purse = findPursePda(vault).address;
  const ata = associatedTokenAddress(vault, USDC);
  const genesis = b58decode(await call<string>("getGenesisHash", []));
  const blockhash = b58decode((await call<{ value: { blockhash: string } }>("getLatestBlockhash", [])).value.blockhash);
  const rent = 23_858_880n;
  const initData = concat(Uint8Array.of(0), identity, falcon.publicKey, u64(0n), u64(rent), ed25519.sign(initMessage(program, identity, falcon.publicKey, 0n, rent), secret));
  const setup = [
    ix(program, [[FUNDER, true], [vault, true], [system]], initData),
    ix(system, [[FUNDER, true], [vault, true]], transfer(VAULT_FUNDS - purseFunds)),
    ...(inPurse ? [ix(system, [[FUNDER, true], [purse, true]], transfer(purseFunds + BigInt(PURSE_RENT)))] : []),
    ix(b58decode(ATA_PROGRAM), [[FUNDER, true], [ata, true], [vault, true], [USDC], [system], [token]], Uint8Array.of(1)),
    ix(token, [[associatedTokenAddress(FUNDER, USDC), true], [ata, true], [FUNDER, true]], concat(Uint8Array.of(3), u64(USDC_FUNDS))),
  ];
  const spend = async (nonce: bigint, action: Uint8Array) => {
    const expiry = expiryFor(BigInt(await call<number>("getSlot", [{ commitment: "confirmed" }])));
    const message = spendMessageV2(program, genesis, vault, 1, nonce, expiry, action);
    return concat(Uint8Array.of(1), u64(nonce), u64(expiry), ed25519.sign(message, secret), padFalconSignature(falconSign(message, falcon.secretKey)), action);
  };

  /** Preview one app transaction, with the vault as it stands right after `setup`. */
  async function preview(appTx: Uint8Array): Promise<SignPreview> {
    const parsed = await parseWithTables(appTx, call);
    if (!parsed) throw new Error("the app transaction could not be read");
    let tables: Uint8Array[][] | undefined;
    const first = readDappTransaction(appTx, vault);
    if (!first.ok && first.lookupKeys?.length) {
      const { lookupAddresses } = await import("../src/shared/solana-tx.js");
      tables = [];
      for (const table of first.lookupKeys) {
        const info = await call<{ value: { data: [string, string] } }>("getAccountInfo", [key(table), { encoding: "base64" }]);
        tables.push(lookupAddresses(new Uint8Array(Buffer.from(info.value.data[0], "base64"))));
      }
    }
    const read = tables ? readDappTransaction(appTx, vault, tables) : first;
    if (!read.ok) throw new Error(read.message);
    const plan = read.plan;
    const seed = inPurse ? [] : [ix(system, [[FEE_PAYER, true], [purse, true]], transfer(BigInt(PURSE_RENT)))];
    let wrapped: ParsedIx[];
    if (plan.kind === "spl") {
      wrapped = [ix(program, [[vault, true], [plan.source, true], [plan.dest, true], [plan.program]], await spend(0n, splTransferAction(plan.program, plan.source, plan.dest, plan.amount)))];
    } else if (plan.kind === "sol") {
      // The same split the wallet makes for an app's SOL request.
      const parts = splitSolSend(plan.lamports, VAULT_FUNDS - purseFunds, purseFunds) ?? [{ amount: plan.lamports, fromPurse: true }];
      wrapped = [];
      for (const [i, part] of parts.entries()) {
        const accounts: [Uint8Array, boolean?][] = [[vault, true], [plan.dest, true], [system], ...(part.fromPurse ? [[purse, true] as [Uint8Array, boolean]] : [])];
        wrapped.push(ix(program, accounts, await spend(BigInt(i), solTransferAction(plan.dest, part.amount))));
      }
    } else {
      const inner = payWithPurse([...routeAtaOpens(plan.instructions, vault), ...plan.instructions], vault, purse).map((item) => ({
        programId: key(item.program), data: b64(item.data),
        accounts: item.accounts.map((a) => ({ pubkey: key(a.key), isSigner: a.signer, isWritable: a.writable })),
      }));
      const bytes = compileDappWrap({
        feePayer: FEE_PAYER, vault, purse, blockhash, inner, lookups: [], seedPurse: !inPurse, seedLamports: PURSE_RENT,
        sweepData: await spend(0n, solTransferAction(vault, 0n)), spendData: await spend(1n, swapCpiAction(vault, inner, purse)),
      });
      const held = parseDappTransaction(bytes);
      if (!held.ok) throw new Error(held.message);
      wrapped = held.tx.instructions;
    }
    // The vault is not on chain, so "before" is what the setup instructions alone leave behind.
    const before = [key(vault), key(ata), ...(inPurse ? [key(purse)] : [])];
    const staged: PreviewCall = async (method, params) => {
      if (method !== "getMultipleAccounts") return call(method, params);
      const addresses = params[0] as string[];
      const real = await call<{ value: unknown[] }>(method, params);
      const made = await call<{ value: { err: unknown; accounts: unknown[] } }>("simulateTransaction", [
        b64(pack(setup, blockhash)), { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, accounts: { encoding: "base64", addresses: before } },
      ]);
      expect(made.value.err).toBeNull();
      return { value: real.value.map((row, i) => before.includes(addresses[i]) ? made.value.accounts[before.indexOf(addresses[i])] : row) } as never;
    };
    return previewWrapped({ owner: key(vault), purse: key(purse), wrapped: pack([...setup, ...wrapped], blockhash), requested: [parsed], call: staged });
  }

  const app = (programId: Uint8Array, accounts: Uint8Array[], data: Uint8Array) => compileLegacy({
    signers: [vault],
    writableUnsigned: accounts.filter((k) => key(k) !== key(vault)),
    readonlyUnsigned: [programId],
    blockhash,
    instructions: [{ program: programId, accounts, data }],
  });
  return { vault, ata, preview, app };
}

const show = (name: string, p: SignPreview) =>
  console.log(`${name}: ${p.status} | ${p.changes.map((c) => `${c.direction} ${c.text}`).join(", ") || "no changes"} | fee ${p.feeText} | ${p.warnings.map((w) => w.text).join(" / ") || "no warnings"}`);

describe.skipIf(!process.env.PQ_V1_SIMULATE)("pre-sign preview on mainnet", () => {
  it.each([["the purse", VAULT_FUNDS], ["the vault account", 0n], ["both", 20_000_000n]])("pays a SOL send from %s and shows it exactly", async (name, purseFunds) => {
    const w = await wallet(purseFunds);
    const p = await w.preview(w.app(system, [w.vault, stranger], transfer(30_000_000n)));
    show(`sol send from ${name}`, p);
    expect(p.status).toBe("ok");
    expect(p.changes.map((c) => [c.mint, c.delta])).toEqual([["SOL", -30_000_000n]]);
    expect(p.feeText).toBe("Paid by the relayer");
    expect(p.warnings).toEqual([]);
  }, 60_000);

  it("shows a USDC send and warns when it is nearly everything", async () => {
    const w = await wallet();
    const dest = associatedTokenAddress(FUNDER, USDC);
    const p = await w.preview(w.app(token, [w.ata, dest, w.vault], concat(Uint8Array.of(3), u64(19_000_000n))));
    show("usdc send", p);
    expect(p.status).toBe("ok");
    expect(p.changes.map((c) => c.text)).toEqual(["19 USDC"]);
    expect(p.changes[0].direction).toBe("out");
    expect(p.warnings.map((warning) => warning.code)).toEqual(["high-outflow"]);
  }, 60_000);

  it("asks for a second look at a token approval", async () => {
    const w = await wallet();
    const p = await w.preview(w.app(token, [w.ata, stranger, w.vault], concat(Uint8Array.of(4), u64(5_000_000n))));
    show("approve", p);
    expect(p.status).toBe("ok");
    expect(p.changes).toEqual([]);
    expect(p.needsAck).toBe(true);
    expect(p.warnings).toHaveLength(1);
    expect(p.warnings[0].text).toContain(`${key(stranger)} spending rights over 5 USDC`);
  }, 60_000);

  it("says a send of more than the vault holds is likely to fail", async () => {
    const w = await wallet(VAULT_FUNDS);
    const p = await w.preview(w.app(system, [w.vault, stranger], transfer(9_000_000_000n)));
    show("too much", p);
    expect(p.status).toBe("reverted");
    expect(p.needsAck).toBe(true);
    expect(JSON.stringify(p.warnings)).not.toContain("InvalidAccountForFee");
  }, 60_000);

  it("shows both sides of a real Jupiter swap, without the relayer's purse top-up", async () => {
    const w = await wallet();
    const quote = await (await fetch(`https://lite-api.jup.ag/swap/v1/quote?inputMint=${WSOL}&outputMint=${key(USDC)}&amount=10000000&slippageBps=100&onlyDirectRoutes=true&maxAccounts=24`)).json() as { outAmount?: string };
    const swap = await (await fetch("https://lite-api.jup.ag/swap/v1/swap", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ quoteResponse: quote, userPublicKey: key(w.vault), wrapAndUnwrapSol: true, skipUserAccountsRpcCalls: true }),
    })).json() as { swapTransaction?: string };
    expect(swap.swapTransaction).toBeTruthy();
    const p = await w.preview(new Uint8Array(Buffer.from(swap.swapTransaction!, "base64")));
    show(`swap, quoted ${Number(quote.outAmount) / 1e6} USDC`, p);
    expect(p.status).toBe("ok");
    const sol = p.changes.find((c) => c.mint === "SOL")!;
    const usdc = p.changes.find((c) => c.mint === key(USDC))!;
    expect(sol.delta).toBeLessThanOrEqual(-10_000_000n);
    expect(sol.delta).toBeGreaterThan(-13_000_000n);
    expect(Number(usdc.delta) / Number(quote.outAmount)).toBeGreaterThan(0.98);
    expect(p.changes).toHaveLength(2);
  }, 60_000);
});
