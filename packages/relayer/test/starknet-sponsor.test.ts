import { describe, expect, it } from "vitest";
import { Keypair } from "@solana/web3.js";
import { hash, num, shortString } from "starknet";
import { createServer } from "../src/server.js";
import { RateLimits } from "../src/limits.js";
import { VAULT_PROGRAM_ID } from "../src/policy.js";
import { HolderService } from "../src/holder.js";
import {
  HYBRID_V2_CLASS,
  OZ_ACCOUNT_CLASS,
  StarknetSponsor,
  assertDeployShape,
  assertMigrationCalls,
  assertSponsoredTxCalls,
  expectedDeployAddress,
  maxFeeFri,
  scrubSponsorText,
} from "../src/starknet-sponsor.js";

const EXTENSION_ORIGIN = "chrome-extension://fpdpncdcckpddippjlpgdiefoojmfchf";
const SEPOLIA_HYBRID = "0x5faf94f20ce4b58b22805b4199b889adb302904301890d3d723bea7b62a9f72";
const SEPOLIA_VERIFIER = "0x2255fc213bf39d1df2129c9e068b363f2b11a27b70b4b2c48df8ea4275f1c92";
const STRK = "0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d";
const ETH = "0x049d36570d4e46f48e99674bd3fcc84644ddd6b96f7c741b1562b82f9e004dc7";
const USDC = "0x053c91253bc9682c04929ca02ed00b3e423f6710d2ee7e0d5ebb06f3ecf368a8";
const SEPOLIA_AVNU = "0x2c56e8b00dbe2a71e57472685378fc8988bba947e9a99b26a00fade2b4fe7c2";
const TX_ACCOUNT = "0xabc";
const SALT = "0x1234";
const SECRET = "0x00aabbccddeeff00112233445566778899aabbccddeeff0011223344556677";
const SPONSOR_ADDRESS = "0x111";
const RPC = "http://127.0.0.1:9/starknet-secret/v0_10/alchemy-key-should-not-leak";

function falconFelts(): string[] {
  return Array.from({ length: 29 }, (_, i) => num.toHex(i + 1));
}

function proofFelts(): string[] {
  return Array.from({ length: 62 }, (_, i) => num.toHex(1000 + i));
}

function ozMigrationCalls(address: string) {
  const migrate = [
    SALT,
    "0x1d",
    ...falconFelts(),
    SEPOLIA_VERIFIER,
    "0x3e",
    ...proofFelts(),
  ];
  return [
    { to: address, selector: hash.getSelectorFromName("upgrade"), calldata: [SEPOLIA_HYBRID] },
    { to: address, selector: hash.getSelectorFromName("migrate"), calldata: migrate },
  ];
}

describe("deploy address and class checks", () => {
  it("accepts the OZ constructor shape and refuses anything else", () => {
    const address = expectedDeployAddress(SALT, OZ_ACCOUNT_CLASS, [SALT]);
    const ok = assertDeployShape({
      address,
      classHash: OZ_ACCOUNT_CLASS,
      salt: SALT,
      calldata: [SALT],
      network: "sepolia",
    });
    expect(ok.address).toBe(num.toHex(address));
    expect(() => assertDeployShape({
      address,
      classHash: SEPOLIA_HYBRID,
      salt: SALT,
      calldata: [SALT],
      network: "sepolia",
    })).toThrow(/class is not allowed/);
    expect(() => assertDeployShape({
      address,
      classHash: OZ_ACCOUNT_CLASS,
      salt: SALT,
      calldata: [SALT, "0x1"],
      network: "sepolia",
    })).toThrow(/constructor is not allowed/);
    expect(() => assertDeployShape({
      address: "0x999",
      classHash: OZ_ACCOUNT_CLASS,
      salt: SALT,
      calldata: [SALT],
      network: "sepolia",
    })).toThrow(/address does not match/);
  });
});

describe("migration-shape allowlist", () => {
  it("accepts the OZ upgrade+migrate pair and the Argent packed upgrade", () => {
    const address = "0xabc";
    const oz = assertMigrationCalls(address, ozMigrationCalls(address), "sepolia");
    expect(oz).toHaveLength(2);
    expect(oz[0]!.entrypoint).toBe("upgrade");
    expect(oz[1]!.entrypoint).toBe("migrate");

    const args = [
      SALT,
      "0x1d",
      ...falconFelts(),
      SEPOLIA_VERIFIER,
      "0x3e",
      ...proofFelts(),
    ];
    const argent = assertMigrationCalls(address, [{
      to: address,
      selector: hash.getSelectorFromName("upgrade"),
      calldata: [SEPOLIA_HYBRID, num.toHex(args.length), ...args],
    }], "sepolia");
    expect(argent).toHaveLength(1);

    expect(() => assertMigrationCalls(address, [{
      to: "0xdef",
      selector: hash.getSelectorFromName("upgrade"),
      calldata: [SEPOLIA_HYBRID],
    }], "sepolia")).toThrow(/calls are not allowed/);

    expect(() => assertMigrationCalls(address, [{
      to: address,
      selector: hash.getSelectorFromName("transfer"),
      calldata: ["0x1", "0x2"],
    }], "sepolia")).toThrow(/calls are not allowed/);

    expect(() => assertMigrationCalls(address, [{
      to: address,
      selector: hash.getSelectorFromName("upgrade"),
      calldata: [SEPOLIA_HYBRID],
    }, {
      to: address,
      selector: hash.getSelectorFromName("migrate"),
      calldata: [SALT, "0x1d", ...falconFelts(), "0x1", "0x3e", ...proofFelts()],
    }], "sepolia")).toThrow(/calls are not allowed/);
  });
});

function transferCall(token: string, to = "0xdef") {
  return { to: token, selector: hash.getSelectorFromName("transfer"), calldata: [to, "0x1", "0x0"] };
}

function swapCalldata(account: string, o: { sell?: string; buy?: string; to?: string; fee?: string } = {}) {
  return [
    o.sell ?? STRK, "0x1", "0x0",
    o.buy ?? ETH, "0x2", "0x0",
    "0x1", "0x0",
    o.to ?? account,
    o.fee ?? "0x0",
    "0x0",
    "0x1",
  ];
}

function swapCalls(account: string, o: { approve?: boolean; sell?: string; buy?: string; to?: string; fee?: string; spender?: string } = {}) {
  const sell = o.sell ?? STRK;
  const calls = [];
  if (o.approve !== false) {
    calls.push({
      to: sell,
      entrypoint: "approve",
      calldata: [o.spender ?? SEPOLIA_AVNU, "0x1", "0x0"],
    });
  }
  calls.push({
    to: SEPOLIA_AVNU,
    entrypoint: "multi_route_swap",
    calldata: swapCalldata(account, o),
  });
  return calls;
}

describe("everyday tx allowlist", () => {
  it("accepts STRK/ETH transfers, AVNU swaps, and rotation self-calls", () => {
    const strk = assertSponsoredTxCalls(TX_ACCOUNT, [transferCall(STRK)], "sepolia");
    expect(strk).toHaveLength(1);
    expect(strk[0]!.entrypoint).toBe("transfer");

    const eth = assertSponsoredTxCalls(TX_ACCOUNT, [{
      contractAddress: ETH,
      entrypoint: "transfer",
      calldata: ["0xdef", "0x5", "0x0"],
    }], "sepolia");
    expect(eth).toHaveLength(1);

    const swap = assertSponsoredTxCalls(TX_ACCOUNT, swapCalls(TX_ACCOUNT), "sepolia");
    expect(swap.map((row) => row.entrypoint)).toEqual(["approve", "multi_route_swap"]);

    const swapOnly = assertSponsoredTxCalls(TX_ACCOUNT, swapCalls(TX_ACCOUNT, { approve: false }), "sepolia");
    expect(swapOnly).toHaveLength(1);

    const increase = assertSponsoredTxCalls(TX_ACCOUNT, [
      { to: STRK, entrypoint: "increase_allowance", calldata: [SEPOLIA_AVNU, "0x9", "0x0"] },
      { to: SEPOLIA_AVNU, selector: hash.getSelectorFromName("multi_route_swap"), calldata: swapCalldata(TX_ACCOUNT) },
    ], "sepolia");
    expect(increase[0]!.entrypoint).toBe("increase_allowance");

    const camel = assertSponsoredTxCalls(TX_ACCOUNT, [
      { to: ETH, entrypoint: "increaseAllowance", calldata: [SEPOLIA_AVNU, "0x9", "0x0"] },
      { to: SEPOLIA_AVNU, entrypoint: "multi_route_swap", calldata: swapCalldata(TX_ACCOUNT, { sell: ETH, buy: STRK }) },
    ], "sepolia");
    expect(camel[0]!.entrypoint).toBe("increaseAllowance");

    const rotate = assertSponsoredTxCalls(TX_ACCOUNT, [
      { to: TX_ACCOUNT, entrypoint: "rotate_falcon_public_key", calldata: ["0x1"] },
      { to: TX_ACCOUNT, selector: hash.getSelectorFromName("rotate_ecdsa_public_key"), calldata: ["0x2"] },
    ], "sepolia");
    expect(rotate.map((row) => row.entrypoint)).toEqual(["rotate_falcon_public_key", "rotate_ecdsa_public_key"]);
  });

  it("refuses foreign contracts, unlisted tokens, upgrade self-calls, and mixed categories", () => {
    expect(() => assertSponsoredTxCalls(TX_ACCOUNT, [], "sepolia")).toThrow(/calls are not allowed/);
    expect(() => assertSponsoredTxCalls(TX_ACCOUNT, [transferCall(USDC)], "sepolia")).toThrow(/calls are not allowed/);
    expect(() => assertSponsoredTxCalls(TX_ACCOUNT, [{
      to: "0x999",
      entrypoint: "transfer",
      calldata: ["0xdef", "0x1", "0x0"],
    }], "sepolia")).toThrow(/calls are not allowed/);
    expect(() => assertSponsoredTxCalls(TX_ACCOUNT, [{
      to: TX_ACCOUNT,
      entrypoint: "upgrade",
      calldata: [HYBRID_V2_CLASS],
    }], "sepolia")).toThrow(/calls are not allowed/);
    expect(() => assertSponsoredTxCalls(TX_ACCOUNT, [
      transferCall(STRK),
      ...swapCalls(TX_ACCOUNT, { approve: false }),
    ], "sepolia")).toThrow(/calls are not allowed/);
    expect(() => assertSponsoredTxCalls(TX_ACCOUNT, swapCalls(TX_ACCOUNT, { fee: "0x1" }), "sepolia"))
      .toThrow(/calls are not allowed/);
    expect(() => assertSponsoredTxCalls(TX_ACCOUNT, swapCalls(TX_ACCOUNT, { to: "0x999" }), "sepolia"))
      .toThrow(/calls are not allowed/);
    expect(() => assertSponsoredTxCalls(TX_ACCOUNT, swapCalls(TX_ACCOUNT, { buy: USDC }), "sepolia"))
      .toThrow(/calls are not allowed/);
    expect(() => assertSponsoredTxCalls(TX_ACCOUNT, [{
      to: TX_ACCOUNT,
      entrypoint: "set_verifier_class_hash",
      calldata: [SEPOLIA_VERIFIER],
    }], "sepolia")).toThrow(/calls are not allowed/);
  });
});

describe("fee helpers and secret scrubbing", () => {
  it("computes a fri fee and strips secrets from text", () => {
    const fee = maxFeeFri({
      l1_gas: { max_amount: "10", max_price_per_unit: "2" },
      l2_gas: { max_amount: "100", max_price_per_unit: "3" },
      l1_data_gas: { max_amount: "4", max_price_per_unit: "5" },
    }, 7n);
    expect(fee).toBe(20n + 300n + 20n + 700n);
    const scrubbed = scrubSponsorText(`fail ${SECRET} at ${RPC}`, [SECRET, RPC]);
    expect(scrubbed).not.toContain(SECRET);
    expect(scrubbed).not.toContain(RPC);
    expect(scrubbed).toContain("[key]");
    expect(scrubbed).toContain("[rpc]");
  });
});

function mockSponsor(overrides: {
  classHashAt?: (address: string) => Promise<string | null>;
  getClassByHash?: (classHash: string) => Promise<unknown>;
  callContract?: (req: any) => Promise<string[]>;
  estimateInvokeFee?: () => Promise<any>;
  execute?: () => Promise<{ transaction_hash: string }>;
  getNonce?: () => Promise<string>;
  now?: () => number;
} = {}) {
  let nonce = 3n;
  const provider = {
    getClassHashAt: overrides.classHashAt ?? (async () => OZ_ACCOUNT_CLASS),
    getClassByHash: overrides.getClassByHash ?? (async () => ({ abi: [] })),
    callContract: overrides.callContract ?? (async (req: any) => {
      if (req.entrypoint === "balance_of") return ["0xde0b6b3a7640000", "0x0"]; // 1 STRK
      if (req.entrypoint === "is_valid_signature") return [shortString.encodeShortString("VALID")];
      if (req.entrypoint === "get_public_key") return [SPONSOR_ADDRESS];
      return ["0x1"];
    }),
  } as any;
  const account = {
    address: SPONSOR_ADDRESS,
    signer: { getPubKey: async () => SPONSOR_ADDRESS },
    getNonce: overrides.getNonce ?? (async () => {
      const value = nonce;
      return num.toHex(value);
    }),
    estimateInvokeFee: overrides.estimateInvokeFee ?? (async () => ({
      resourceBounds: {
        l1_gas: { max_amount: "1", max_price_per_unit: "1" },
        l2_gas: { max_amount: "1", max_price_per_unit: "1" },
        l1_data_gas: { max_amount: "1", max_price_per_unit: "1" },
      },
      tip: 0,
    })),
    execute: overrides.execute ?? (async () => {
      nonce += 1n;
      return { transaction_hash: num.toHex(nonce) };
    }),
  } as any;
  let now = 1_700_000_000_000;
  const sponsor = new StarknetSponsor({
    privateKey: SECRET,
    address: SPONSOR_ADDRESS,
    rpcUrl: RPC,
    maxFeeFri: 10n ** 18n,
    minBalanceFri: 10n ** 17n,
    provider,
    account,
    now: overrides.now ?? (() => now),
    randomNonce: () => "0xabc",
  });
  return {
    sponsor,
    advance: (ms: number) => { now += ms; },
    setNow: (value: number) => { now = value; },
  };
}

describe("build expiry, replay, and bad signature", () => {
  it("refuses an expired or reused buildId and checks the signature before submit", async () => {
    const { sponsor, advance } = mockSponsor();
    const address = expectedDeployAddress(SALT, OZ_ACCOUNT_CLASS, [SALT]);
    const built = await sponsor.buildUpgrade({
      address,
      calls: ozMigrationCalls(address),
      network: "sepolia",
    });
    expect(built.buildId).toBeTruthy();
    expect(built.typed_data.domain.name).toBe("Account.execute_from_outside");
    expect(built.typed_data.domain.version).toBe("2");

    advance(16 * 60_000);
    await expect(sponsor.executeUpgrade({ buildId: built.buildId, signature: ["0x1", "0x2"] }))
      .rejects.toThrow(/expired/);

    const again = await sponsor.buildUpgrade({
      address,
      calls: ozMigrationCalls(address),
      network: "sepolia",
    });
    const bad = mockSponsor({
      callContract: async (req: any) => {
        if (req.entrypoint === "balance_of") return ["0xde0b6b3a7640000", "0x0"];
        if (req.entrypoint === "is_valid_signature") return ["0x0"];
        return ["0x1"];
      },
    });
    // Copy build into the bad-signature sponsor by rebuilding there.
    const rebuilt = await bad.sponsor.buildUpgrade({
      address,
      calls: ozMigrationCalls(address),
      network: "sepolia",
    });
    await expect(bad.sponsor.executeUpgrade({ buildId: rebuilt.buildId, signature: ["0x1", "0x2"] }))
      .rejects.toThrow(/signature is not valid/);

    const ok = mockSponsor();
    const live = await ok.sponsor.buildUpgrade({
      address,
      calls: ozMigrationCalls(address),
      network: "sepolia",
    });
    const first = await ok.sponsor.executeUpgrade({ buildId: live.buildId, signature: ["0x1", "0x2"] });
    expect(first.transaction_hash).toMatch(/^0x/);
    await expect(ok.sponsor.executeUpgrade({ buildId: live.buildId, signature: ["0x1", "0x2"] }))
      .rejects.toThrow(/not valid|already used/);
    void again;
  });
});

describe("nonce queue and budget caps", () => {
  it("serializes concurrent submits through one nonce chain", async () => {
    const order: number[] = [];
    let nonce = 10n;
    let gate = 0;
    const { sponsor } = mockSponsor({
      getNonce: async () => num.toHex(nonce),
      execute: async () => {
        const mine = ++gate;
        order.push(mine);
        await new Promise((resolve) => setTimeout(resolve, 20));
        order.push(mine + 10);
        nonce += 1n;
        return { transaction_hash: num.toHex(nonce) };
      },
    });
    const address = expectedDeployAddress(SALT, OZ_ACCOUNT_CLASS, [SALT]);
    (sponsor as any).provider.getClassHashAt = async () => null;
    const runs = await Promise.all([
      sponsor.deploy({ address, classHash: OZ_ACCOUNT_CLASS, salt: SALT, calldata: [SALT], network: "sepolia" }),
      sponsor.deploy({ address, classHash: OZ_ACCOUNT_CLASS, salt: SALT, calldata: [SALT], network: "sepolia" }),
    ]);
    expect(runs).toHaveLength(2);
    expect(order).toEqual([1, 11, 2, 12]);
  });

  it("enforces the hourly fri budget and per-IP deploy day cap", () => {
    const limits = new RateLimits(6, 60, 3, () => 1_000, 60, 20, 3, 1e9, 12, 5e8, 2e8, 1e9, 30, 30, 120, 2e7, 300, 30, 120, 10);
    limits.configureStarknetSponsor({ friPerHour: 100n, deploysPerIpPerDay: 1 });
    limits.hitStarknetFri(60n);
    limits.hitStarknetFri(40n);
    expect(() => limits.hitStarknetFri(1n)).toThrow(/sponsored STRK budget/);
    limits.hitStarknetDeployIp("1.1.1.1");
    expect(() => limits.hitStarknetDeployIp("1.1.1.1")).toThrow(/sponsored deploys/);
    limits.hitStarknetDeployIp("2.2.2.2");
  });
});

describe("HTTP sponsor routes", () => {
  async function listen(sponsor: StarknetSponsor, limits = new RateLimits()) {
    const feePayer = Keypair.generate();
    const holder = new HolderService({
      rpcUrl: null,
      programId: new (await import("@solana/web3.js")).PublicKey(VAULT_PROGRAM_ID),
      balances: async () => ({ amounts: [0n], supply: 1_000_000_000_000_000n }),
    });
    const server = createServer({
      cluster: "mainnet-beta",
      programId: VAULT_PROGRAM_ID,
      feePayer,
      rpcUrl: "http://127.0.0.1:9/solana",
      starknetRpcUrl: RPC,
      limits,
      starknetSponsor: sponsor,
      holder,
      paymaster: null,
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no port");
    const base = `http://127.0.0.1:${address.port}`;
    return {
      base,
      close: () => server.close(),
      post: (path: string, body: unknown) => fetch(`${base}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: EXTENSION_ORIGIN },
        body: JSON.stringify(body),
      }),
      get: (path: string) => fetch(`${base}${path}`),
    };
  }

  it("reports starknetSponsor on /v1/info and keeps secrets out of responses", async () => {
    const { sponsor } = mockSponsor();
    const http = await listen(sponsor);
    const info = await http.get("/v1/info");
    expect(info.status).toBe(200);
    const body = await info.json() as { starknetSponsor: boolean; paymaster: boolean };
    expect(body.starknetSponsor).toBe(true);
    expect(body.paymaster).toBe(true);
    expect(JSON.stringify(body)).not.toContain(SECRET);
    expect(JSON.stringify(body)).not.toContain("alchemy-key");

    const address = expectedDeployAddress(SALT, OZ_ACCOUNT_CLASS, [SALT]);
    (sponsor as any).provider.getClassHashAt = async (addr: string) => (
      num.toHex(addr) === num.toHex(address) ? null : OZ_ACCOUNT_CLASS
    );
    const deploy = await http.post("/v1/starknet/sponsor/deploy", {
      address,
      classHash: OZ_ACCOUNT_CLASS,
      salt: SALT,
      calldata: [SALT],
      network: "sepolia",
    });
    expect(deploy.status).toBe(200);
    const deployed = await deploy.json() as { transaction_hash?: string; error?: string };
    expect(deployed.transaction_hash).toMatch(/^0x/);
    expect(JSON.stringify(deployed)).not.toContain(SECRET);
    expect(JSON.stringify(deployed)).not.toContain(RPC);

    const evil = await fetch(`${http.base}/v1/starknet/sponsor/deploy`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://evil.example" },
      body: JSON.stringify({ address, classHash: OZ_ACCOUNT_CLASS, salt: SALT, calldata: [SALT], network: "sepolia" }),
    });
    expect(evil.status).toBe(403);
    http.close();
  });

  it("maps paymaster deploy and invoke through the sponsor when enabled", async () => {
    const { sponsor } = mockSponsor();
    const http = await listen(sponsor);
    const address = expectedDeployAddress(SALT, OZ_ACCOUNT_CLASS, [SALT]);
    (sponsor as any).provider.getClassHashAt = async (addr: string) => (
      sameAddr(addr, address) ? null : OZ_ACCOUNT_CLASS
    );
    const built = await http.post("/v1/paymaster", {
      method: "paymaster_buildTransaction",
      network: "sepolia",
      params: {
        transaction: {
          type: "deploy",
          deployment: {
            address,
            class_hash: OZ_ACCOUNT_CLASS,
            salt: SALT,
            calldata: [SALT],
            version: 1,
            unique: "0x0",
          },
        },
        parameters: { version: "0x1", fee_mode: { mode: "sponsored" } },
      },
    });
    expect(built.status).toBe(200);
    const builtBody = await built.json() as { result: { deployment: { address: string }; parameters: { starknet_sponsor?: boolean } } };
    expect(builtBody.result.parameters.starknet_sponsor).toBe(true);

    const executed = await http.post("/v1/paymaster", {
      method: "paymaster_executeTransaction",
      network: "sepolia",
      params: {
        transaction: { type: "deploy", deployment: builtBody.result.deployment },
        parameters: { version: "0x1", fee_mode: { mode: "sponsored" } },
      },
    });
    expect(executed.status).toBe(200);
    const execBody = await executed.json() as { result: { transaction_hash: string } };
    expect(execBody.result.transaction_hash).toMatch(/^0x/);

    (sponsor as any).provider.getClassHashAt = async () => OZ_ACCOUNT_CLASS;
    const upgradeBuild = await http.post("/v1/paymaster", {
      method: "paymaster_buildTransaction",
      network: "sepolia",
      params: {
        transaction: {
          type: "invoke",
          invoke: { user_address: address, calls: ozMigrationCalls(address) },
        },
        parameters: { version: "0x1", fee_mode: { mode: "sponsored" } },
      },
    });
    expect(upgradeBuild.status).toBe(200);
    const upgradeBody = await upgradeBuild.json() as { result: { typed_data: unknown; parameters: { build_id: string } } };
    expect(upgradeBody.result.typed_data).toBeTruthy();
    expect(upgradeBody.result.parameters.build_id).toBeTruthy();

    const rejected = await http.post("/v1/paymaster", {
      method: "paymaster_buildTransaction",
      network: "sepolia",
      params: { transaction: { type: "deploy_and_invoke" }, parameters: {} },
    });
    expect(rejected.status).toBe(400);
    http.close();
  });
});

function sameAddr(a: string, b: string): boolean {
  try { return BigInt(a) === BigInt(b); }
  catch { return false; }
}

function hybridSig(): string[] {
  return Array.from({ length: 62 }, (_, i) => num.toHex(i + 1));
}

function mockTxSponsor(overrides: Parameters<typeof mockSponsor>[0] = {}) {
  return mockSponsor({
    classHashAt: async () => HYBRID_V2_CLASS,
    ...overrides,
  });
}

describe("everyday tx build and execute", () => {
  it("refuses buildTx when the account is not hybrid v2", async () => {
    const { sponsor } = mockSponsor();
    await expect(sponsor.buildTx({
      address: TX_ACCOUNT,
      calls: [transferCall(STRK)],
      network: "sepolia",
    })).rejects.toThrow(/hybrid v2/);
  });

  it("refuses buildTx and executeTx when the hybrid v2 class is not declared", async () => {
    const { sponsor } = mockTxSponsor({
      getClassByHash: async () => { throw new Error("Class hash not found"); },
    });
    expect(await sponsor.txAvailable()).toBe(false);
    await expect(sponsor.buildTx({
      address: TX_ACCOUNT,
      calls: [transferCall(STRK)],
      network: "sepolia",
    })).rejects.toThrow(/not available/);
    await expect(sponsor.executeTx({ buildId: "missing", signature: hybridSig() }))
      .rejects.toThrow(/not available/);
  });

  it("refuses expired, reused, and badly signed tx builds", async () => {
    const { sponsor, advance } = mockTxSponsor();
    const built = await sponsor.buildTx({
      address: TX_ACCOUNT,
      calls: [transferCall(STRK)],
      network: "sepolia",
    });
    expect(built.typed_data.domain.name).toBe("Account.execute_from_outside");
    expect(built.parameters.starknet_tx_sponsor).toBe(true);

    advance(16 * 60_000);
    await expect(sponsor.executeTx({ buildId: built.buildId, signature: hybridSig() }))
      .rejects.toThrow(/expired/);

    const bad = mockTxSponsor({
      callContract: async (req: any) => {
        if (req.entrypoint === "balance_of") return ["0xde0b6b3a7640000", "0x0"];
        if (req.entrypoint === "is_valid_signature") return ["0x0"];
        return ["0x1"];
      },
    });
    const rebuilt = await bad.sponsor.buildTx({
      address: TX_ACCOUNT,
      calls: [transferCall(STRK)],
      network: "sepolia",
    });
    await expect(bad.sponsor.executeTx({ buildId: rebuilt.buildId, signature: hybridSig() }))
      .rejects.toThrow(/signature is not valid/);

    const ok = mockTxSponsor();
    const live = await ok.sponsor.buildTx({
      address: TX_ACCOUNT,
      calls: [transferCall(STRK)],
      network: "sepolia",
    });
    const first = await ok.sponsor.executeTx({ buildId: live.buildId, signature: hybridSig() });
    expect(first.transaction_hash).toMatch(/^0x/);
    await expect(ok.sponsor.executeTx({ buildId: live.buildId, signature: hybridSig() }))
      .rejects.toThrow(/not valid|already used/);
  });
});

describe("HTTP everyday tx sponsor routes", () => {
  async function listen(sponsor: StarknetSponsor, limits = new RateLimits()) {
    const feePayer = Keypair.generate();
    const holder = new HolderService({
      rpcUrl: null,
      programId: new (await import("@solana/web3.js")).PublicKey(VAULT_PROGRAM_ID),
      balances: async () => ({ amounts: [0n], supply: 1_000_000_000_000_000n }),
    });
    const server = createServer({
      cluster: "mainnet-beta",
      programId: VAULT_PROGRAM_ID,
      feePayer,
      rpcUrl: "http://127.0.0.1:9/solana",
      starknetRpcUrl: RPC,
      limits,
      starknetSponsor: sponsor,
      holder,
      paymaster: null,
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no port");
    const base = `http://127.0.0.1:${address.port}`;
    return {
      base,
      close: () => server.close(),
      post: (path: string, body: unknown) => fetch(`${base}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: EXTENSION_ORIGIN },
        body: JSON.stringify(body),
      }),
      get: (path: string) => fetch(`${base}${path}`),
    };
  }

  it("reports starknetTxSponsor, builds and executes a transfer, and refuses an evil origin", async () => {
    const { sponsor } = mockTxSponsor();
    const http = await listen(sponsor);
    const info = await http.get("/v1/info");
    expect(info.status).toBe(200);
    const body = await info.json() as { starknetSponsor: boolean; starknetTxSponsor: boolean; paymaster: boolean };
    expect(body.starknetSponsor).toBe(true);
    expect(body.starknetTxSponsor).toBe(true);
    expect(body.paymaster).toBe(true);

    const built = await http.post("/v1/starknet/sponsor/tx/build", {
      address: TX_ACCOUNT,
      calls: [transferCall(STRK)],
      network: "sepolia",
    });
    expect(built.status).toBe(200);
    const builtBody = await built.json() as { buildId: string; typed_data: unknown; parameters: { starknet_tx_sponsor?: boolean } };
    expect(builtBody.buildId).toBeTruthy();
    expect(builtBody.typed_data).toBeTruthy();
    expect(builtBody.parameters.starknet_tx_sponsor).toBe(true);

    const executed = await http.post("/v1/starknet/sponsor/tx/execute", {
      buildId: builtBody.buildId,
      signature: hybridSig(),
      network: "sepolia",
    });
    expect(executed.status).toBe(200);
    const execBody = await executed.json() as { transaction_hash?: string };
    expect(execBody.transaction_hash).toMatch(/^0x/);
    expect(JSON.stringify(execBody)).not.toContain(SECRET);
    expect(JSON.stringify(execBody)).not.toContain(RPC);

    const evil = await fetch(`${http.base}/v1/starknet/sponsor/tx/build`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://evil.example" },
      body: JSON.stringify({ address: TX_ACCOUNT, calls: [transferCall(STRK)], network: "sepolia" }),
    });
    expect(evil.status).toBe(403);
    http.close();
  });

  it("returns 503 when the hybrid v2 class is not declared", async () => {
    const { sponsor } = mockTxSponsor({
      getClassByHash: async () => { throw new Error("Class hash not found"); },
    });
    const http = await listen(sponsor);
    const info = await http.get("/v1/info");
    expect(await info.json()).toMatchObject({ starknetSponsor: true, starknetTxSponsor: false });
    const built = await http.post("/v1/starknet/sponsor/tx/build", {
      address: TX_ACCOUNT,
      calls: [transferCall(STRK)],
      network: "sepolia",
    });
    expect(built.status).toBe(503);
    http.close();
  });

  it("enforces the hourly fri budget after a sponsored tx execute", async () => {
    const limits = new RateLimits();
    limits.configureStarknetSponsor({ friPerHour: 3n, deploysPerIpPerDay: 5 });
    const { sponsor } = mockTxSponsor();
    const http = await listen(sponsor, limits);

    const firstBuild = await http.post("/v1/starknet/sponsor/tx/build", {
      address: TX_ACCOUNT,
      calls: [transferCall(STRK)],
      network: "sepolia",
    });
    const firstBody = await firstBuild.json() as { buildId: string };
    const firstExec = await http.post("/v1/starknet/sponsor/tx/execute", {
      buildId: firstBody.buildId,
      signature: hybridSig(),
      network: "sepolia",
    });
    expect(firstExec.status).toBe(200);

    const secondBuild = await http.post("/v1/starknet/sponsor/tx/build", {
      address: TX_ACCOUNT,
      calls: [transferCall(STRK)],
      network: "sepolia",
    });
    const secondBody = await secondBuild.json() as { buildId: string };
    const secondExec = await http.post("/v1/starknet/sponsor/tx/execute", {
      buildId: secondBody.buildId,
      signature: hybridSig(),
      network: "sepolia",
    });
    expect(secondExec.status).toBe(429);
    const refused = await secondExec.json() as { error?: string };
    expect(refused.error).toMatch(/budget is spent/);
    http.close();
  });
});

describe("disabled sponsor leaves AVNU fallback path", () => {
  it("forwards to the configured paymaster when the self-hosted sponsor is off", async () => {
    const feePayer = Keypair.generate();
    const forwarded: string[] = [];
    const server = createServer({
      cluster: "mainnet-beta",
      programId: VAULT_PROGRAM_ID,
      feePayer,
      rpcUrl: "http://127.0.0.1:9/solana",
      limits: new RateLimits(),
      starknetSponsor: null,
      paymaster: {
        url: "",
        apiKey: "paymaster-secret-value",
        forward: async (_url, body, apiKey) => {
          forwarded.push(body);
          expect(apiKey).toBe("paymaster-secret-value");
          return JSON.stringify({ jsonrpc: "2.0", id: 1, result: true });
        },
      },
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no port");
    const info = await fetch(`http://127.0.0.1:${address.port}/v1/info`);
    expect(await info.json()).toMatchObject({ starknetSponsor: false, starknetTxSponsor: false, paymaster: true });
    const res = await fetch(`http://127.0.0.1:${address.port}/v1/paymaster`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: EXTENSION_ORIGIN },
      body: JSON.stringify({ method: "paymaster_isAvailable", params: {}, network: "sepolia" }),
    });
    expect(res.status).toBe(200);
    expect(forwarded.length).toBe(1);
    expect(JSON.stringify(await res.json())).not.toContain("paymaster-secret-value");
    server.close();
  });
});
