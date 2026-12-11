// Spec test gates 2 and 3 as real transactions on starknet-devnet forked from Sepolia. The fork
// already holds the real wallet classes (Argent, Xverse, OKX, Braavos, OpenZeppelin) and the pinned
// hybrid classes from release/testnet-v1.json. Nothing is sent to Sepolia. Run with:
//
//   starknet-devnet --seed 0 --port 5050 --fork-network <Sepolia RPC v0_10 URL>
//   PQ_DEVNET=http://127.0.0.1:5050 npx vitest run --root packages/kit test/devnet.e2e.test.ts
//
// Use your own Sepolia RPC for the fork: the public ones rate-limit (429) under this load.
//
// Per wallet class: derive keys -> deploy the classical account -> inspectAccount -> migrationCalls
// -> stored keys equal the derived keys on a pinned class -> hybrid transfer (simulate with
// validation, then send) -> ECDSA-only transfer rejected. Gate 3: a migration with a tampered key
// proof reverts and leaves the classical account unchanged and working.
import { describe, expect, it } from "vitest";
import { Account, CallData, RpcProvider, Signer, cairo, constants, ec, hash, num, stark, type Call } from "starknet";
import { entropyToMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english";
import { sha256 } from "@noble/hashes/sha256";
import { utf8ToBytes } from "@noble/hashes/utils";
import * as kit from "../src/index.js";

const DEVNET = process.env.PQ_DEVNET;
const provider = new RpcProvider({ nodeUrl: `${DEVNET ?? "http://127.0.0.1:5050"}/rpc` });
const RECIPIENT = "0x064b48806902a367c8598f4f95c305e8c1a1acba5f082d294a43793113115691"; // devnet predeployed #0
const BRAAVOS_BASE = "0x03d16c7a9a60b0593bd202f660a28c5d76e0403601d9ccc7e4fa253b6a70c201";
const TIMEOUT = 300_000;

// PUBLIC test words from fixed public entropy. Devnet only; never fund them anywhere real.
const WORDS = entropyToMnemonic(sha256(utf8ToBytes("pq-vault public fixture 0")), wordlist);
// Fresh key indices on every run, so a long-lived devnet can be reused.
const RUN = (Date.now() % 1_000_000) * 16;

// Wallet classes on Sepolia and their constructors (upstream signer/wallet_migrate_demo.mjs).
type WalletCase = { name: string; profile: kit.EcdsaProfile; cls?: string; impl?: string; ctor?: (pk: string) => (string | number)[] };
const WALLETS: WalletCase[] = [
  { name: "openzeppelin", profile: "pq", cls: kit.OZ_ACCOUNT_CLASS, ctor: (pk) => [pk] },
  { name: "argent-0.3.1", profile: "argentx", cls: "0x29927c8af6bccf3f6fda035981e765a7bdbf18a2dc0d630494f8758aa908e2b", ctor: (pk) => [pk, 0] },
  { name: "argent-0.4.0", profile: "argentx", cls: "0x036078334509b514626504edc9fb252328d1a240e4e948bef8d0c08dff45927f", ctor: (pk) => [0, pk, 1] },
  { name: "argent-0.5.0", profile: "argentx", cls: "0x073414441639dcd11d1846f287650a00c60c416b9d3ba45d31c651672125b2c2", ctor: (pk) => [0, pk, 1] },
  { name: "xverse", profile: "pq", cls: "0x663fc01a0dbe1bacc4cd2a4c856eb9784b255a20988aa33d4d52b6fc20bd024", ctor: (pk) => [0, pk, 1] },
  { name: "okx", profile: "pq", cls: "0x1c0bb51e2ce73dc007601a1e7725453627254016c28f118251a71bbb0507fcb", ctor: (pk) => [pk, 0] },
  { name: "braavos-1.2.0", profile: "braavos", impl: "0x3957f9f5a1cbfe918cedc2015c85200ca51a5f7506ecb6de98a5207b759bf8a" },
];

// ----------------------------------------------------------------------------- helpers

async function mint(address: string, fri: bigint) {
  const body = `{"jsonrpc":"2.0","id":1,"method":"devnet_mint","params":{"address":"${address}","amount":${fri.toString()},"unit":"FRI"}}`;
  const r: any = await (await fetch(`${DEVNET}/rpc`, { method: "POST", headers: { "content-type": "application/json" }, body })).json();
  if (r.error) throw new Error(`mint failed: ${JSON.stringify(r.error)}`);
}

/** An attacker who forged the classical key but has no Falcon key. */
class EcdsaOnlySigner extends Signer {
  protected async signRaw(msgHash: string): Promise<any> {
    const e = ec.starkCurve.sign(num.toHex(msgHash), this.pk as string);
    return [num.toHex(e.r), num.toHex(e.s)];
  }
}

/** Braavos DEPLOY_ACCOUNT signature: [r, s, impl, 9 zero params, chain_id, aux_r, aux_s]. */
class BraavosDeploySigner extends Signer {
  constructor(pk: string, private readonly impl: string) {
    super(pk);
  }
  protected async signRaw(msgHash: string): Promise<any> {
    const aux = [this.impl, 0, 0, 0, 0, 0, 0, 0, 0, 0, (kit.IS_MAINNET ? constants.StarknetChainId.SN_MAIN : constants.StarknetChainId.SN_SEPOLIA)].map((x) => num.toHex(x));
    const a = ec.starkCurve.sign(hash.computePoseidonHashOnElements(aux), this.pk as string);
    const t = ec.starkCurve.sign(num.toHex(msgHash), this.pk as string);
    return [num.toHex(t.r), num.toHex(t.s), ...aux, num.toHex(a.r), num.toHex(a.s)];
  }
}

const transfer = (amount: bigint): Call => ({
  contractAddress: kit.TOKENS.STRK.address,
  entrypoint: "transfer",
  calldata: CallData.compile({ recipient: RECIPIENT, amount: cairo.uint256(amount) }),
});

async function status(txHash: string): Promise<string> {
  try {
    await provider.waitForTransaction(txHash, { retryInterval: 200 });
  } catch {
    /* reverted transactions throw; the receipt says which */
  }
  const r: any = await provider.getTransactionReceipt(txHash);
  const st = r.execution_status ?? r.value?.execution_status ?? "UNKNOWN";
  if (st === "REVERTED") console.log("revert:", txHash, String(r.revert_reason ?? r.value?.revert_reason).slice(0, 1500));
  return st;
}

async function generousBounds(): Promise<any> {
  const b: any = await provider.getBlockWithTxHashes("latest");
  return {
    l1_gas: { max_amount: 0n, max_price_per_unit: BigInt(b.l1_gas_price.price_in_fri) * 2n },
    l1_data_gas: { max_amount: 5000n, max_price_per_unit: BigInt(b.l1_data_gas_price.price_in_fri) * 2n },
    l2_gas: { max_amount: 400_000_000n, max_price_per_unit: BigInt(b.l2_gas_price.price_in_fri) * 2n },
  };
}

// cairoVersion "1": starknet.js otherwise calls getClassAt to detect it, which devnet's fork cannot
// serve for an account whose class was replaced. Our accounts are always Cairo 1.
const account = (address: string, signer: string | Signer) => new Account({ provider, address, signer, cairoVersion: "1" });

async function deployClassical(w: WalletCase, index: number) {
  const keys = kit.prepareKeys(kit.deriveAccountKeys(WORDS, index, w.profile));
  const braavos = !!w.impl;
  const deployClass = braavos ? BRAAVOS_BASE : w.cls!;
  const ctor = braavos ? [keys.ecdsaPublicKey] : w.ctor!(keys.ecdsaPublicKey).map((x) => num.toHex(x));
  const address = num.toHex(hash.calculateContractAddressFromHash(keys.ecdsaPublicKey, deployClass, ctor, 0));
  await mint(address, 1000n * 10n ** 18n);
  const deployer = account(address, braavos ? new BraavosDeploySigner(keys.ecdsaPrivateKey, w.impl!) : keys.ecdsaPrivateKey);
  // Braavos reads its deploy signature in the constructor and fee estimation sends an empty one,
  // so Braavos deploys with explicit bounds.
  const d = await deployer.deployAccount(
    { classHash: deployClass, constructorCalldata: ctor, addressSalt: keys.ecdsaPublicKey, contractAddress: address },
    braavos ? ({ resourceBounds: await generousBounds() } as any) : {},
  );
  expect(await status(d.transaction_hash)).toBe("SUCCEEDED");
  return { address, keys, classical: account(address, keys.ecdsaPrivateKey) };
}

// ----------------------------------------------------------------------------- gate 2

describe.runIf(!!DEVNET)("gate 2: in-place migration per wallet class (devnet fork)", () => {
  it.each(WALLETS.map((w, i) => [w.name, w, i] as const))(
    "%s: migrates, verifies, signs hybrid, rejects ECDSA-only",
    async (_, w, i) => {
      const { address, keys, classical } = await deployClassical(w, RUN + i);
      const classBefore = num.toHex(await provider.getClassHashAt(address));

      const info = await kit.inspectAccount(provider, address);
      expect(info.migratable, info.reason).toBe(true);

      const calls = kit.migrationCalls(info, keys, { verifierClass: kit.VERIFIERS["shake-baseline"] });
      // Argent, Xverse and OKX share Argent's upgrade callback: one call. Braavos and OZ: two.
      expect(calls.map((c) => c.entrypoint)).toEqual(info.kind === "argent" ? ["upgrade"] : ["upgrade", "migrate"]);
      expect(await status((await classical.execute(calls)).transaction_hash)).toBe("SUCCEEDED");

      // Spec s5 step 5: same address, pinned class, stored keys = derived keys, pinned verifier.
      const state = await kit.readHybridState(provider, address);
      expect(kit.verifyStoredKeys(state, keys)).toEqual([]);
      expect(kit.isPinnedAccountClass(state.classHash)).toBe(true);
      expect(state.classHash).not.toBe(classBefore);
      expect(kit.verifierId(state.verifierClassHash)).toBe("shake-baseline");

      // Hybrid transfer the way the extension sends it: simulate with validation, then send.
      const hybrid = account(address, new kit.HybridSigner(keys));
      const sent = await kit.simulateThenExecute(hybrid, [transfer(10n ** 15n)]);
      expect(await status(sent.transaction_hash!)).toBe("SUCCEEDED");

      // An attacker with only the ECDSA key cannot move funds.
      const forger = account(address, new EcdsaOnlySigner(keys.ecdsaPrivateKey));
      await expect(forger.execute([transfer(10n ** 15n)], { resourceBounds: (sent.simulation as any).resourceBounds } as any)).rejects.toThrow(
        /invalid signature|validat/i,
      );
    },
    TIMEOUT,
  );
});

// ----------------------------------------------------------------------------- gate 3

describe.runIf(!!DEVNET)("gate 3: tampered key proof (devnet fork)", () => {
  it(
    "reverts, leaves the classical account unchanged and working",
    async () => {
      const { address, keys, classical } = await deployClassical(WALLETS[0]!, RUN + 100); // OZ: [upgrade, migrate]
      const classBefore = num.toHex(await provider.getClassHashAt(address));
      const calls = kit.migrationCalls(await kit.inspectAccount(provider, address), keys, { verifierClass: kit.VERIFIERS["shake-baseline"] });
      const data = [...(calls[1]!.calldata as string[])];
      data[data.length - 1] = num.toHex(BigInt(data[data.length - 1]!) ^ 1n); // last Falcon felt of the proof
      const tampered: Call[] = [calls[0]!, { ...calls[1]!, calldata: data }];

      await expect(classical.estimateInvokeFee(tampered)).rejects.toThrow(/invalid key proof|Migratable/i);
      const sent = await classical.execute(tampered, { resourceBounds: await generousBounds() } as any);
      expect(await status(sent.transaction_hash)).toBe("REVERTED");

      expect(num.toHex(await provider.getClassHashAt(address))).toBe(classBefore);
      expect((await kit.inspectAccount(provider, address)).migratable).toBe(true);
      expect(await status((await classical.execute([transfer(10n ** 15n)])).transaction_hash)).toBe("SUCCEEDED");
    },
    TIMEOUT,
  );
});

// ----------------------------------------------------------------------------- threat model C3

describe.runIf(!!DEVNET)("bootstrap-exposed account: class replaced without migrate (devnet fork)", () => {
  // Our kit cannot build this state (gate 4); other tooling can. Built here by hand.
  async function exposedAccount(index: number) {
    const acc = await deployClassical(WALLETS[0]!, index); // OZ
    const upgradeAlone: Call = { contractAddress: acc.address, entrypoint: "upgrade", calldata: [kit.CLASSES.HybridMigratableAccount] };
    expect(await status((await acc.classical.execute([upgradeAlone])).transaction_hash)).toBe("SUCCEEDED");
    const state = await kit.readHybridState(provider, acc.address);
    expect(kit.isBootstrapExposed(state)).toBe(true);
    return { ...acc, state };
  }

  it(
    "an ECDSA forger registers their own keys and takes the account (why it is an emergency)",
    async () => {
      const { address, keys } = await exposedAccount(RUN + 200);
      const attacker = kit.prepareKeys(kit.deriveAccountKeys(WORDS, RUN + 201, "pq"));
      const steal: Call = { contractAddress: address, entrypoint: "migrate", calldata: kit.migrationArgs(attacker, kit.VERIFIERS["shake-baseline"]) };
      // Signed with the owner's ECDSA key only: what a quantum attacker can forge.
      const forger = account(address, new EcdsaOnlySigner(keys.ecdsaPrivateKey));
      expect(await status((await forger.execute([steal])).transaction_hash)).toBe("SUCCEEDED");
      const after = await kit.readHybridState(provider, address);
      expect(kit.verifyStoredKeys(after, attacker)).toEqual([]);
      expect(kit.verifyStoredKeys(after, keys)).not.toEqual([]);
    },
    TIMEOUT,
  );

  it(
    "rescueMigrationCalls registers the owner's keys; afterwards ECDSA-only is rejected",
    async () => {
      const { address, keys, classical, state } = await exposedAccount(RUN + 300);
      const calls = kit.rescueMigrationCalls(address, state, keys, { verifierClass: kit.VERIFIERS["shake-baseline"] });
      expect(await status((await classical.execute(calls)).transaction_hash)).toBe("SUCCEEDED");
      const after = await kit.readHybridState(provider, address);
      expect(kit.isBootstrapExposed(after)).toBe(false);
      expect(kit.verifyStoredKeys(after, keys)).toEqual([]);

      const sent = await kit.simulateThenExecute(account(address, new kit.HybridSigner(keys)), [transfer(10n ** 15n)]);
      expect(await status(sent.transaction_hash!)).toBe("SUCCEEDED");
      const forger = account(address, new EcdsaOnlySigner(keys.ecdsaPrivateKey));
      await expect(forger.execute([transfer(10n ** 15n)], { resourceBounds: (sent.simulation as any).resourceBounds } as any)).rejects.toThrow(/invalid signature|validat/i);
    },
    TIMEOUT,
  );
});

// ----------------------------------------------------------------------------- gate 7 (D10)

describe.runIf(!!DEVNET)("gate 7: return to classical (devnet fork)", () => {
  // The rollback helper is not on Sepolia yet, so it is declared on the fork from contracts/
  // (build it first: `cd contracts && scarb build`).
  const built = (name: string) => new URL(`../../../contracts/target/dev/pq_vault_contracts_ClassicalRollback.${name}.json`, import.meta.url);
  let declared: Promise<void> | null = null;
  const declareRollback = () =>
    (declared ??= (async () => {
      const { readFileSync } = await import("node:fs");
      const contract = JSON.parse(readFileSync(built("contract_class"), "utf8"));
      const casm = JSON.parse(readFileSync(built("compiled_contract_class"), "utf8"));
      expect(hash.computeSierraContractClassHash(contract)).toBe(num.toHex(kit.ROLLBACK_CLASS)); // pinned = built
      const { classical } = await deployClassical(WALLETS[0]!, RUN + 499);
      const d = await classical.declareIfNot({ contract, casm });
      if (d.transaction_hash) expect(await status(d.transaction_hash)).toBe("SUCCEEDED");
    })());

  async function hybridAccount(w: WalletCase, index: number) {
    const acc = await deployClassical(w, index);
    const calls = kit.migrationCalls(await kit.inspectAccount(provider, acc.address), acc.keys, { verifierClass: kit.VERIFIERS["shake-baseline"] });
    expect(await status((await acc.classical.execute(calls)).transaction_hash)).toBe("SUCCEEDED");
    return { ...acc, hybrid: account(acc.address, new kit.HybridSigner(acc.keys)) };
  }

  it(
    "one hybrid-signed transaction returns the account to classical, storage cleared; it can migrate again",
    async () => {
      await declareRollback();
      const { address, keys, classical, hybrid } = await hybridAccount(WALLETS[0]!, RUN + 400);
      const calls = kit.rollbackCalls(address, await kit.readHybridState(provider, address), keys);
      expect(calls.map((c) => c.entrypoint)).toEqual(["upgrade", "finish_rollback"]);
      const sent = await kit.simulateThenExecute(hybrid, calls);
      expect(await status(sent.transaction_hash!)).toBe("SUCCEEDED");

      expect(await kit.verifyRolledBack(provider, address, keys)).toEqual([]);
      // Classical again: the ECDSA key alone signs; a hybrid signature is not what OZ accepts.
      expect(await status((await classical.execute([transfer(10n ** 15n)])).transaction_hash)).toBe("SUCCEEDED");
      await expect(hybrid.execute([transfer(10n ** 15n)], { resourceBounds: await generousBounds() } as any)).rejects.toThrow(/invalid signature|validat/i);

      // Nothing stale: the inspector sees a clean OpenZeppelin account and migration works again.
      const info = await kit.inspectAccount(provider, address);
      expect(info.kind).toBe("openzeppelin");
      expect(info.migratable, info.reason).toBe(true);
      const again = kit.migrationCalls(info, keys, { verifierClass: kit.VERIFIERS["shake-baseline"] });
      expect(await status((await classical.execute(again)).transaction_hash)).toBe("SUCCEEDED");
      expect(kit.verifyStoredKeys(await kit.readHybridState(provider, address), keys)).toEqual([]);
      expect(await status((await kit.simulateThenExecute(hybrid, [transfer(10n ** 15n)])).transaction_hash!)).toBe("SUCCEEDED");
    },
    TIMEOUT,
  );

  it(
    "an account that started as Argent rolls back to a working OpenZeppelin account that reports SRC6",
    async () => {
      await declareRollback();
      const { address, keys, hybrid } = await hybridAccount(WALLETS[2]!, RUN + 410); // argent-0.4.0
      const sent = await kit.simulateThenExecute(hybrid, kit.rollbackCalls(address, await kit.readHybridState(provider, address), keys));
      expect(await status(sent.transaction_hash!)).toBe("SUCCEEDED");
      expect(await kit.verifyRolledBack(provider, address, keys)).toEqual([]);
      const src6 = await provider.callContract({ contractAddress: address, entrypoint: "supports_interface", calldata: ["0x2ceccef7f994940b3962a6c67e0ba4fcd37df7d131417c604f91e03caecc1cd"] });
      expect(BigInt(src6[0]!)).toBe(1n);
      expect(await status((await account(address, keys.ecdsaPrivateKey).execute([transfer(10n ** 15n)])).transaction_hash)).toBe("SUCCEEDED");
    },
    TIMEOUT,
  );

  it(
    "an ECDSA forger cannot roll a hybrid account back",
    async () => {
      await declareRollback();
      const { address, keys } = await hybridAccount(WALLETS[0]!, RUN + 420);
      const calls = kit.rollbackCalls(address, await kit.readHybridState(provider, address), keys);
      const forger = account(address, new EcdsaOnlySigner(keys.ecdsaPrivateKey));
      await expect(forger.execute(calls, { resourceBounds: await generousBounds() } as any)).rejects.toThrow(/invalid signature|validat/i);
      expect(kit.isPinnedAccountClass(num.toHex(await provider.getClassHashAt(address)))).toBe(true);
    },
    TIMEOUT,
  );

  // On a real sequencer a library call into an undeclared class fails the whole transaction
  // (contracts/tests/fuzz.cairo cannot show this: snforge treats it as a test crash).
  it(
    "undeclared verifier: switching to it reverts and leaves the account as it was",
    async () => {
      const { address, keys, hybrid } = await hybridAccount(WALLETS[0]!, RUN + 430);
      const random = num.toHex(BigInt(hash.computePoseidonHashOnElements([RUN, 7])) >> 8n);
      const call: Call = { contractAddress: address, entrypoint: "set_verifier_class_hash", calldata: [random] };
      const sent = await hybrid.execute([call], { resourceBounds: await generousBounds() } as any);
      expect(await status(sent.transaction_hash)).toBe("REVERTED");
      const state = await kit.readHybridState(provider, address);
      expect(kit.verifyStoredKeys(state, keys)).toEqual([]);
      expect(kit.verifierId(state.verifierClassHash)).toBe("shake-baseline");
    },
    TIMEOUT,
  );

  it(
    "undeclared verifier: a migration naming it reverts and leaves the account classical",
    async () => {
      const { address, keys, classical } = await deployClassical(WALLETS[0]!, RUN + 440);
      const random = num.toHex(BigInt(hash.computePoseidonHashOnElements([RUN, 8])) >> 8n);
      const calls: Call[] = [
        { contractAddress: address, entrypoint: "upgrade", calldata: [kit.CLASSES.HybridMigratableAccount] },
        { contractAddress: address, entrypoint: "migrate", calldata: kit.migrationArgs(keys, random) },
      ];
      const sent = await classical.execute(calls, { resourceBounds: await generousBounds() } as any);
      expect(await status(sent.transaction_hash)).toBe("REVERTED");
      expect(num.toHex(await provider.getClassHashAt(address))).toBe(num.toHex(kit.OZ_ACCOUNT_CLASS));
    },
    TIMEOUT,
  );
});

// ----------------------------------------------------------------------------- hand-over

describe.runIf(!!DEVNET)("hand-over: the old wallet signs, new keys take over (devnet fork)", () => {
  // The account's own wallet (its recovery words stay there) signs the upgrade to NEW keys made
  // from a different set of words. Nothing from the old wallet is needed except its signature.
  const NEW_WORDS = entropyToMnemonic(sha256(utf8ToBytes("pq-vault public fixture handover")), wordlist);
  const CASES = WALLETS.filter((w) => ["openzeppelin", "argent-0.4.0", "argent-0.5.0", "braavos-1.2.0"].includes(w.name));

  it("refuses new keys unless the caller asks for a hand-over", async () => {
    const { address, keys: oldKeys } = await deployClassical(WALLETS[0]!, RUN + 300);
    const info = await kit.inspectAccount(provider, address);
    const fresh = kit.prepareKeys(kit.deriveAccountKeys(NEW_WORDS, RUN + 300, "pq"));
    expect(oldKeys.ecdsaPublicKey).not.toBe(fresh.ecdsaPublicKey);
    expect(() => kit.migrationCalls(info, fresh, { verifierClass: kit.VERIFIERS["shake-baseline"] })).toThrow(/do not control/);
  }, TIMEOUT);

  it.each(CASES.map((w, i) => [w.name, w, i] as const))(
    "%s: old wallet signs once; only the new keys control the account",
    async (_, w, i) => {
      const { address, keys: oldKeys, classical } = await deployClassical(w, RUN + 310 + i);
      const fresh = kit.prepareKeys(kit.deriveAccountKeys(NEW_WORDS, RUN + 310 + i, "pq"));
      const info = await kit.inspectAccount(provider, address);
      expect(info.migratable, info.reason).toBe(true);
      const calls = kit.migrationCalls(info, fresh, { verifierClass: kit.VERIFIERS["shake-baseline"], handover: true });
      expect(await status((await classical.execute(calls)).transaction_hash)).toBe("SUCCEEDED");

      const state = await kit.readHybridState(provider, address);
      expect(kit.verifyStoredKeys(state, fresh)).toEqual([]);
      expect(kit.isPinnedAccountClass(state.classHash)).toBe(true);

      const sent = await kit.simulateThenExecute(account(address, new kit.HybridSigner(fresh)), [transfer(10n ** 15n)]);
      expect(await status(sent.transaction_hash!)).toBe("SUCCEEDED");
      const bounds = { resourceBounds: (sent.simulation as any).resourceBounds } as any;
      // The old wallet's key no longer signs for the account, alone or with the new Falcon key.
      await expect(account(address, new EcdsaOnlySigner(oldKeys.ecdsaPrivateKey)).execute([transfer(10n ** 15n)], bounds)).rejects.toThrow(/invalid signature|validat/i);
      const mixed = { ...fresh, ecdsaPrivateKey: oldKeys.ecdsaPrivateKey, ecdsaPublicKey: oldKeys.ecdsaPublicKey };
      await expect(account(address, new kit.HybridSigner(mixed)).execute([transfer(10n ** 15n)], bounds)).rejects.toThrow(/invalid signature|validat/i);
    },
    TIMEOUT,
  );
});

// ----------------------------------------------------------------------------- classic signing

describe.runIf(!!DEVNET)("classic signing: ECDSA alone, the way each wallet signs (devnet fork)", () => {
  const TD = {
    types: {
      StarknetDomain: [{ name: "name", type: "shortstring" }, { name: "version", type: "shortstring" }, { name: "chainId", type: "shortstring" }, { name: "revision", type: "shortstring" }],
      Mail: [{ name: "contents", type: "shortstring" }],
    },
    primaryType: "Mail",
    domain: { name: "classic", version: "1", chainId: kit.IS_MAINNET ? "SN_MAIN" : "SN_SEPOLIA", revision: "1" },
    message: { contents: "hello classic" },
  };
  const VALID = 0x56414c4944n; // 'VALID'

  const CLASSIC: WalletCase[] = [...WALLETS, { name: "braavos-1.1.0", profile: "braavos", impl: "0x2c8c7e6fbcfb3e8e15a46648e8914c6aa1fc506fc1e7fb3d1e19630716174bc" }];
  it.each(CLASSIC.map((w, i) => [w.name, w, i] as const))(
    "%s: allowlisted, key matches, [r, s] signs a transfer and typed data",
    async (_, w, i) => {
      const { address, keys, classical } = await deployClassical(w, RUN + 400 + i);
      const st = await kit.readClassicSigner(provider, address);
      expect(st.family).not.toBe("unknown");
      if (w.impl) expect(BigInt(st.classHash)).toBe(BigInt(w.impl)); // Braavos runs its implementation class
      expect(kit.classicRefusal(st, keys.ecdsaPublicKey)).toBeNull();
      const other = kit.prepareKeys(kit.deriveAccountKeys(WORDS, RUN + 499, w.profile));
      expect(kit.classicRefusal(st, other.ecdsaPublicKey)).toMatch(/not the key from your recovery words/);

      expect(await status((await classical.execute([transfer(10n ** 15n)])).transaction_hash)).toBe("SUCCEEDED");
      const sig = stark.formatSignature(await classical.signMessage(TD as any));
      expect(sig).toHaveLength(2);
      const msgHash = (await import("starknet")).typedData.getMessageHash(TD as any, address);
      const r = await provider.callContract({ contractAddress: address, entrypoint: "is_valid_signature", calldata: [msgHash, "0x2", ...sig.map((x) => num.toHex(x))] }, "latest");
      if (kit.classicMessageRefusal(st.classHash)) {
        // OKX: its own check rejects a plain [r, s] message signature, so the wallet refuses to give one.
        expect(BigInt(r[0]!)).not.toBe(VALID);
      } else {
        expect(BigInt(r[0]!)).toBe(VALID);
      }
    },
    TIMEOUT,
  );

  // A guardian key (public test value) and a deploy signed by owner and guardian, as Argent does.
  const GUARDIAN_PK = "0x1234567890abcdef";
  const G = num.toHex(ec.starkCurve.getStarkKey(GUARDIAN_PK));
  class OwnerAndGuardianSigner extends Signer {
    protected async signRaw(msgHash: string): Promise<any> {
      const o = ec.starkCurve.sign(num.toHex(msgHash), this.pk as string);
      const g = ec.starkCurve.sign(num.toHex(msgHash), GUARDIAN_PK);
      return [o.r, o.s, g.r, g.s].map((x) => num.toHex(x));
    }
  }
  const GUARDED: WalletCase[] = [
    { name: "argent-0.3.1+guardian", profile: "argentx", cls: WALLETS[1]!.cls, ctor: (pk) => [pk, G] },
    { name: "argent-0.4.0+guardian", profile: "argentx", cls: WALLETS[2]!.cls, ctor: (pk) => [0, pk, 0, 0, G] },
    { name: "argent-0.5.0+guardian", profile: "argentx", cls: WALLETS[3]!.cls, ctor: (pk) => [0, pk, 0, 0, G] },
    { name: "xverse+guardian", profile: "pq", cls: WALLETS[4]!.cls, ctor: (pk) => [0, pk, 0, 0, G] },
    { name: "okx+guardian", profile: "pq", cls: WALLETS[5]!.cls, ctor: (pk) => [pk, G] },
  ];
  it.each(GUARDED.map((w, i) => [w.name, w, i] as const))(
    "%s: refused (transactions need the guardian), and the chain agrees",
    async (_, w, i) => {
      const keys = kit.prepareKeys(kit.deriveAccountKeys(WORDS, RUN + 450 + i, w.profile));
      const ctor = w.ctor!(keys.ecdsaPublicKey).map((x) => num.toHex(x));
      const address = num.toHex(hash.calculateContractAddressFromHash(keys.ecdsaPublicKey, w.cls!, ctor, 0));
      await mint(address, 1000n * 10n ** 18n);
      const d = await account(address, new OwnerAndGuardianSigner(keys.ecdsaPrivateKey)).deployAccount({ classHash: w.cls!, constructorCalldata: ctor, addressSalt: keys.ecdsaPublicKey, contractAddress: address });
      expect(await status(d.transaction_hash)).toBe("SUCCEEDED");
      const classical = account(address, keys.ecdsaPrivateKey);
      const st = await kit.readClassicSigner(provider, address);
      expect(st.guardian).toBe(true);
      expect(kit.classicRefusal(st, keys.ecdsaPublicKey)).toMatch(/has a guardian/);
      // What the refusal protects against: the owner's signature alone does not validate.
      const { simulated_transactions: [sim] } = await classical
        .simulateTransaction([{ type: "INVOKE", payload: [transfer(10n ** 15n)] } as any], { skipValidate: false } as any)
        .catch((e: any) => ({ simulated_transactions: [{ error: String(e?.message ?? e) }] as any[] }));
      const t: any = (sim as any).transaction_trace;
      expect((sim as any).error ?? t?.validate_invocation?.revert_reason ?? t?.execute_invocation?.revert_reason).toBeTruthy();
    },
    TIMEOUT,
  );

  it("an unknown class and a hybrid account are refused", async () => {
    const { address, keys, classical } = await deployClassical(WALLETS[0]!, RUN + 470);
    const info = await kit.inspectAccount(provider, address);
    const calls = kit.migrationCalls(info, keys, { verifierClass: kit.VERIFIERS["shake-baseline"] });
    expect(await status((await classical.execute(calls)).transaction_hash)).toBe("SUCCEEDED");
    const st = await kit.readClassicSigner(provider, address);
    expect(st.family).toBe("hybrid");
    expect(kit.classicRefusal(st, keys.ecdsaPublicKey)).toMatch(/upgraded to hybrid/);
    expect(kit.classicRefusal({ ...st, family: "unknown" }, keys.ecdsaPublicKey)).toMatch(/does not know/);
  }, TIMEOUT);
});
