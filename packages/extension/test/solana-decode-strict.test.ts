import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { ed25519 } from "@noble/curves/ed25519";
import {
  decodeInstruction, decodeIntegrityWarnings, decodeInstructions, decodePacket,
} from "../src/shared/solana-decode.js";
import { localPacketPreview, previewTransactions } from "../src/shared/solana-preview.js";
import { parseDappTransaction } from "../src/shared/solana-dapp.js";
import { compileLegacy } from "../src/shared/solana-tx.js";
import { b58decode, b58encode } from "../src/shared/solana-vault.js";
import {
  ATA_PROGRAM, COMPUTE_BUDGET_PROGRAM, JUPITER_PROGRAM, SOLANA_PROGRAM_ID,
  SYSTEM_PROGRAM, TOKEN_2022_PROGRAM, TOKEN_PROGRAM,
} from "../src/shared/solana-net.js";

const owner = ed25519.getPublicKey(new Uint8Array(32).fill(4));
const other = ed25519.getPublicKey(new Uint8Array(32).fill(5));
const hash = new Uint8Array(32).fill(9);

function solTransfer(lamports: bigint, extra = 0): Uint8Array {
  const data = new Uint8Array(12 + extra);
  new DataView(data.buffer).setUint32(0, 2, true);
  new DataView(data.buffer).setBigUint64(4, lamports, true);
  return data;
}

function tokenTransfer(amount: bigint, extra = 0): Uint8Array {
  const data = new Uint8Array(9 + extra);
  data[0] = 3;
  new DataView(data.buffer).setBigUint64(1, amount, true);
  return data;
}

function mustParse(bytes: Uint8Array) {
  const read = parseDappTransaction(bytes);
  if (!read.ok) throw new Error(read.message);
  return read.tx;
}

describe("strict instruction decoding", () => {
  it("fully decodes a SOL transfer with exact bytes", () => {
    const bytes = compileLegacy({
      signers: [owner],
      writableUnsigned: [other],
      readonlyUnsigned: [b58decode(SYSTEM_PROGRAM)],
      blockhash: hash,
      instructions: [{ program: b58decode(SYSTEM_PROGRAM), accounts: [owner, other], data: solTransfer(1_000n) }],
    });
    const row = decodeInstructions(mustParse(bytes).instructions)[0]!;
    expect(row).toMatchObject({ title: "SOL transfer", complete: true });
    expect(row.detail).toContain("SOL");
    expect(decodeIntegrityWarnings([row])).toEqual([]);
  });

  it("flags trailing bytes on a SOL transfer", () => {
    const row = decodeInstruction({
      program: b58decode(SYSTEM_PROGRAM),
      accounts: [{ key: owner, signer: true, writable: true }, { key: other, signer: false, writable: true }],
      data: solTransfer(42n, 3),
    });
    expect(row.complete).toBe(false);
    expect(row.issue).toBe("trailing");
    const warnings = decodeIntegrityWarnings([row]);
    expect(warnings.some((w) => w.code === "trailing-bytes" && w.highSeverity)).toBe(true);
  });

  it("flags a truncated SPL transfer and requires ack in the preview", () => {
    const bytes = compileLegacy({
      signers: [owner],
      writableUnsigned: [other],
      readonlyUnsigned: [b58decode(TOKEN_PROGRAM)],
      blockhash: hash,
      instructions: [{
        program: b58decode(TOKEN_PROGRAM),
        accounts: [owner, other, owner],
        data: tokenTransfer(9n).subarray(0, 5),
      }],
    });
    const tx = mustParse(bytes);
    const preview = previewTransactions({
      owner: b58encode(owner),
      purse: null,
      transactions: [tx],
      pre: {},
      simulations: [{ unavailable: true }],
    });
    expect(preview.needsAck).toBe(true);
    expect(preview.warnings.some((w) => w.code === "partial-decode" && w.highSeverity)).toBe(true);
    expect(preview.decoded.some((row) => row.complete === false)).toBe(true);
  });

  it("recognizes a swap route without vendor wording", () => {
    const row = decodeInstruction({
      program: b58decode(JUPITER_PROGRAM),
      accounts: [],
      data: new Uint8Array(16).fill(1),
    });
    expect(row).toMatchObject({ title: "Token swap", complete: true });
    expect(row.detail.toLowerCase()).not.toMatch(/jupiter|raydium|orca/);
  });

  it("fully decodes compute budget limit and price", () => {
    const limit = new Uint8Array(5);
    limit[0] = 2;
    new DataView(limit.buffer).setUint32(1, 200_000, true);
    const price = new Uint8Array(9);
    price[0] = 3;
    new DataView(price.buffer).setBigUint64(1, 1_000n, true);
    expect(decodeInstruction({ program: b58decode(COMPUTE_BUDGET_PROGRAM), accounts: [], data: limit }).complete).toBe(true);
    expect(decodeInstruction({ program: b58decode(COMPUTE_BUDGET_PROGRAM), accounts: [], data: price }).title).toBe("Compute budget");
  });

  it("decodes associated-token create without saying mint", () => {
    const row = decodeInstruction({
      program: b58decode(ATA_PROGRAM),
      accounts: [
        { key: owner, signer: true, writable: true },
        { key: other, signer: false, writable: true },
        { key: owner, signer: false, writable: false },
        { key: other, signer: false, writable: false },
      ],
      data: Uint8Array.of(1),
    });
    expect(row.complete).toBe(true);
    expect(row.detail.toLowerCase()).not.toContain("mint");
  });

  it("flags an unknown program as incomplete", () => {
    const weird = ed25519.getPublicKey(new Uint8Array(32).fill(7));
    const row = decodeInstruction({ program: weird, accounts: [], data: Uint8Array.of(1, 2, 3) });
    expect(row.complete).toBe(false);
    expect(row.issue).toBe("unknown");
    expect(row.title).toBe("Unknown program call");
  });

  it("local preview of a trailing-byte transfer requires a specific confirmation", () => {
    const bytes = compileLegacy({
      signers: [owner],
      writableUnsigned: [other],
      readonlyUnsigned: [b58decode(SYSTEM_PROGRAM)],
      blockhash: hash,
      instructions: [{ program: b58decode(SYSTEM_PROGRAM), accounts: [owner, other], data: solTransfer(7n, 1) }],
    });
    const preview = localPacketPreview(bytes, b58encode(owner));
    expect(preview.needsAck).toBe(true);
    expect(preview.warnings.some((w) => w.code === "trailing-bytes")).toBe(true);
  });

  it("fully decodes every shared-vault instruction without unknown-instruction warnings", () => {
    const header = (tag: number, signerIndex: number, id: bigint, body = new Uint8Array()) => {
      const data = new Uint8Array(748 + body.length);
      data[0] = tag;
      data[1] = signerIndex;
      new DataView(data.buffer).setBigUint64(2, id, true);
      new DataView(data.buffer).setBigUint64(10, 99n, true);
      data.set(body, 748);
      return data;
    };
    const enableBody = Uint8Array.of(2, 2, ...new Uint8Array(64).fill(1), ...new Uint8Array(64).fill(2));
    const rows = [
      decodeInstruction({ program: b58decode(SOLANA_PROGRAM_ID), accounts: [], data: header(9, 0, 1n, enableBody) }),
      decodeInstruction({ program: b58decode(SOLANA_PROGRAM_ID), accounts: [], data: header(10, 1, 0n, new Uint8Array(897)) }),
      decodeInstruction({
        program: b58decode(SOLANA_PROGRAM_ID),
        accounts: [],
        data: header(11, 0, 0n, (() => {
          const action = new Uint8Array(41);
          action[0] = 0;
          action.set(other, 1);
          new DataView(action.buffer).setBigUint64(33, 1_000n, true);
          return action;
        })()),
      }),
      decodeInstruction({ program: b58decode(SOLANA_PROGRAM_ID), accounts: [], data: header(12, 1, 0n) }),
      decodeInstruction({
        program: b58decode(SOLANA_PROGRAM_ID),
        accounts: [],
        data: (() => {
          const data = new Uint8Array(9);
          data[0] = 13;
          new DataView(data.buffer).setBigUint64(1, 0n, true);
          return data;
        })(),
      }),
      decodeInstruction({ program: b58decode(SOLANA_PROGRAM_ID), accounts: [], data: header(14, 0, 0n) }),
      decodeInstruction({
        program: b58decode(SOLANA_PROGRAM_ID),
        accounts: [],
        data: (() => {
          const data = new Uint8Array(9);
          data[0] = 14;
          new DataView(data.buffer).setBigUint64(1, 3n, true);
          return data;
        })(),
      }),
    ];
    for (const row of rows) {
      expect(row.complete).toBe(true);
      expect(row.issue).toBeUndefined();
      expect(row.title.toLowerCase()).toMatch(/shared vault|propose|approve|cancel|join|run shared/);
    }
    expect(decodeIntegrityWarnings(rows)).toEqual([]);
  });

  it("fully decodes pure ML-DSA shared-vault instructions", () => {
    const header = (tag: number, signerIndex: number, id: bigint, body = new Uint8Array()) => {
      const data = new Uint8Array(2438 + body.length);
      data[0] = tag;
      data[1] = signerIndex;
      new DataView(data.buffer).setBigUint64(2, id, true);
      new DataView(data.buffer).setBigUint64(10, 99n, true);
      data.set(body, 2438);
      return data;
    };
    const enableBody = Uint8Array.of(2, 1, ...new Uint8Array(32).fill(3));
    const rows = [
      decodeInstruction({ program: b58decode(SOLANA_PROGRAM_ID), accounts: [], data: header(9, 0, 1n, enableBody) }),
      decodeInstruction({ program: b58decode(SOLANA_PROGRAM_ID), accounts: [], data: header(10, 1, 0n, new Uint8Array(1312)) }),
      decodeInstruction({ program: b58decode(SOLANA_PROGRAM_ID), accounts: [], data: header(12, 1, 0n) }),
      decodeInstruction({ program: b58decode(SOLANA_PROGRAM_ID), accounts: [], data: header(14, 1, 0n) }),
    ];
    for (const row of rows) {
      expect(row.complete).toBe(true);
      expect(row.issue).toBeUndefined();
    }
    expect(decodeIntegrityWarnings(rows)).toEqual([]);
  });
});

describe("fuzz: malformed instruction data never claims a full known decode", () => {
  it("random System Program payloads are complete only for exact known layouts", () => {
    fc.assert(fc.property(fc.uint8Array({ minLength: 0, maxLength: 80 }), (data) => {
      const row = decodeInstruction({
        program: b58decode(SYSTEM_PROGRAM),
        accounts: [{ key: owner, signer: true, writable: true }, { key: other, signer: false, writable: true }],
        data,
      });
      if (!row.complete) {
        expect(["unknown", "partial", "trailing"]).toContain(row.issue);
        return;
      }
      // Complete System rows must match an exact known length.
      if (row.title === "SOL transfer") expect(data.length).toBe(12);
      else if (row.title === "Advance durable nonce") expect(data.length).toBe(4);
      else if (row.title === "Create account") expect(data.length).toBe(52);
      else if (row.title === "Assign account owner") expect(data.length).toBe(36);
    }), { numRuns: 400 });
  });

  it("random SPL Token payloads never invent a complete transfer with the wrong amount width", () => {
    fc.assert(fc.property(fc.uint8Array({ minLength: 0, maxLength: 40 }), (data) => {
      const row = decodeInstruction({
        program: b58decode(TOKEN_PROGRAM),
        accounts: [
          { key: owner, signer: false, writable: true },
          { key: other, signer: false, writable: true },
          { key: owner, signer: true, writable: false },
        ],
        data,
      });
      if (row.complete && row.title === "SPL Token transfer") {
        expect(data[0] === 3 || data[0] === 12).toBe(true);
        expect(data.length).toBe(data[0] === 3 ? 9 : 10);
      }
      if (!row.complete) expect(decodeIntegrityWarnings([row]).length).toBeGreaterThan(0);
    }), { numRuns: 400 });
  });

  it("random Token-2022 payloads follow the same exact-width rule", () => {
    fc.assert(fc.property(fc.uint8Array({ minLength: 0, maxLength: 40 }), (data) => {
      const row = decodeInstruction({
        program: b58decode(TOKEN_2022_PROGRAM),
        accounts: [
          { key: owner, signer: false, writable: true },
          { key: other, signer: false, writable: true },
          { key: owner, signer: true, writable: false },
        ],
        data,
      });
      if (row.complete && /transfer/i.test(row.title)) {
        expect([9, 10]).toContain(data.length);
      }
    }), { numRuns: 300 });
  });

  it("random vault program payloads never claim completeness with short headers", () => {
    fc.assert(fc.property(fc.uint8Array({ minLength: 0, maxLength: 200 }), (data) => {
      const rows = decodeInstructions([{
        program: b58decode(SOLANA_PROGRAM_ID),
        accounts: [{ key: owner, signer: false, writable: true }],
        data,
      }]);
      for (const row of rows) {
        if (row.complete) {
          // Tag 8 prepare is exactly one byte. Execute proposal and expired cancel are 9 bytes.
          // Every other complete vault layout is long.
          if (data.length === 1) expect(data[0]).toBe(8);
          else if (data.length === 9) expect([13, 14]).toContain(data[0]);
          else expect(data.length).toBeGreaterThan(100);
        } else expect(row.issue).toBeTruthy();
      }
    }), { numRuns: 300 });
  });

  it("garbage packets either fail to parse or never silently look fully understood", () => {
    fc.assert(fc.property(fc.uint8Array({ minLength: 1, maxLength: 120 }), (raw) => {
      const decoded = decodePacket(raw);
      if (!decoded.length) return;
      // If anything decoded, incomplete rows must raise hard warnings when present.
      const bad = decoded.filter((row) => row.complete === false);
      if (bad.length) expect(decodeIntegrityWarnings(bad).every((w) => w.highSeverity)).toBe(true);
    }), { numRuns: 250 });
  });
});

describe("ML-DSA vault layouts", () => {
  const program = b58decode(SOLANA_PROGRAM_ID);
  const accounts = [{ key: owner, signer: false, writable: true }];

  it("fully decodes tag 7 open and tag 8 prepare", () => {
    const open = new Uint8Array(1 + 1312 + 8 + 8);
    open[0] = 7;
    new DataView(open.buffer).setBigUint64(1 + 1312 + 8, 172_886_400n, true);
    const openRow = decodeInstruction({ program, accounts: [
      { key: owner, signer: true, writable: true },
      { key: other, signer: false, writable: true },
      { key: owner, signer: false, writable: false },
    ], data: open });
    expect(openRow).toMatchObject({ title: "Open vault", complete: true });
    expect(openRow.detail.toLowerCase()).toContain("rent");
    expect(decodeIntegrityWarnings([openRow])).toEqual([]);

    const prepare = decodeInstruction({ program, accounts, data: Uint8Array.of(8) });
    expect(prepare).toMatchObject({ title: "Prepare vault", complete: true });
    expect(decodeIntegrityWarnings([prepare])).toEqual([]);
  });

  it("flags trailing bytes on tag 8 and truncated tag 7", () => {
    const trailing = decodeInstruction({ program, accounts, data: Uint8Array.of(8, 0) });
    expect(trailing.complete).toBe(false);
    expect(trailing.issue).toBe("trailing");
    expect(decodeIntegrityWarnings([trailing]).some((w) => w.code === "trailing-bytes")).toBe(true);

    const partial = decodeInstruction({ program, accounts, data: Uint8Array.of(7, 1, 2, 3) });
    expect(partial.complete).toBe(false);
    expect(partial.issue).toBe("partial");
  });

  it("fully decodes an ML-DSA SOL spend and close", () => {
    // Pure ML-DSA: no Ed25519 vault signature in the header.
    const header = 1 + 8 + 8 + 2420;
    const sol = new Uint8Array(header + 41);
    sol[0] = 1;
    sol[header] = 0;
    sol.set(other, header + 1);
    new DataView(sol.buffer).setBigUint64(header + 33, 1_000n, true);
    const spend = decodeInstruction({ program, accounts: [
      { key: owner, signer: false, writable: true },
      { key: other, signer: false, writable: true },
    ], data: sol });
    expect(spend).toMatchObject({ title: "Vault SOL transfer", complete: true });
    expect(decodeIntegrityWarnings([spend])).toEqual([]);

    const close = new Uint8Array(header + 1);
    close[0] = 6;
    close[header] = 8;
    const closeRow = decodeInstruction({ program, accounts, data: close });
    expect(closeRow).toMatchObject({ title: "Vault close", complete: true });
  });

  it("flags a truncated ML-DSA spend", () => {
    const shortHeader = new Uint8Array(700);
    shortHeader[0] = 1;
    const partial = decodeInstruction({ program, accounts, data: shortHeader });
    expect(partial.complete).toBe(false);
    expect(partial.issue).toBe("partial");

    // Full pure ML-DSA header (2437) plus a truncated SOL-transfer action.
    const truncated = new Uint8Array(2437 + 10);
    truncated[0] = 1;
    truncated[2437] = 0;
    const row = decodeInstruction({ program, accounts, data: truncated });
    expect(row.complete).toBe(false);
    expect(["partial", "trailing"]).toContain(row.issue);
    expect(decodeIntegrityWarnings([row]).length).toBeGreaterThan(0);
  });

  it("create review with tag 7 plus three prepares needs no unknown-instruction warning", () => {
    const open = new Uint8Array(1 + 1312 + 8 + 8);
    open[0] = 7;
    new DataView(open.buffer).setBigUint64(1 + 1312 + 8, 172_886_400n, true);
    const ixs = [
      { program, accounts: [{ key: owner, signer: true, writable: true }, { key: other, signer: false, writable: true }], data: open },
      { program, accounts, data: Uint8Array.of(8) },
      { program, accounts, data: Uint8Array.of(8) },
      { program, accounts, data: Uint8Array.of(8) },
    ];
    const rows = decodeInstructions(ixs);
    expect(rows.every((row) => row.complete)).toBe(true);
    expect(decodeIntegrityWarnings(rows)).toEqual([]);
    expect(rows.filter((row) => row.title === "Prepare vault")).toHaveLength(3);
  });
});
