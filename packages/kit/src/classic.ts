// Classic (not upgraded, ECDSA-only) accounts: which wallet classes this wallet signs for with the
// account's STARK key alone, and the checks before every such signature.
//
// A classic account is signed the way its own wallet signs it: a plain [r, s] STARK-curve ECDSA
// signature over the transaction hash or the SNIP-12 message hash. That is the format every class
// below accepts from its single STARK owner/signer when no guardian, co-signer or strong signer is
// set (checked per class on a Sepolia fork: kit/test/devnet.e2e.test.ts, "classic signing").
// Anything else is refused: an account this wallet cannot fully sign for alone, or does not know.
import { num, type ProviderInterface } from "starknet";
import { OZ_ACCOUNT_CLASS, isPinnedAccountClass, same } from "./release.js";

export type ClassicFamily = "openzeppelin" | "argent" | "braavos";
/** How to read the signer setup of an Argent-family class. */
type ArgentApi = "v3" | "v4" | "v5";

export interface ClassicClass {
  family: ClassicFamily;
  /** Wallet and version, for messages. */
  label: string;
  argentApi?: ArgentApi;
  /**
   * false: the class's own is_valid_signature rejects a plain [r, s] over a SNIP-12 hash (OKX:
   * returns 0, and isValidSignature reverts 'okx/invalid-signature', on a Sepolia fork), so this
   * wallet does not sign messages for it. Its transactions validate normally.
   */
  messages?: false;
}

/**
 * Allowlist: account classes this wallet signs for with ECDSA alone. Sierra classes, declared with
 * the same hash on Sepolia and mainnet (read from both, Dec 11, 2026). Never extended from user
 * input or from a dapp. Braavos accounts are deployed through a base class and run one of the
 * implementation classes listed here.
 */
export const CLASSIC_CLASSES: Record<string, ClassicClass> = {
  [num.toHex(OZ_ACCOUNT_CLASS)]: { family: "openzeppelin", label: "OpenZeppelin account" },
  "0x1a736d6ed154502257f02b1ccdf4d9d1089f80811cd6acad48e6b6a9d1f2003": { family: "argent", label: "Ready / Argent X 0.3.0", argentApi: "v3" },
  "0x29927c8af6bccf3f6fda035981e765a7bdbf18a2dc0d630494f8758aa908e2b": { family: "argent", label: "Ready / Argent X 0.3.1", argentApi: "v3" },
  "0x36078334509b514626504edc9fb252328d1a240e4e948bef8d0c08dff45927f": { family: "argent", label: "Ready / Argent X 0.4.0", argentApi: "v4" },
  "0x73414441639dcd11d1846f287650a00c60c416b9d3ba45d31c651672125b2c2": { family: "argent", label: "Ready / Argent X 0.5.0", argentApi: "v5" },
  "0x663fc01a0dbe1bacc4cd2a4c856eb9784b255a20988aa33d4d52b6fc20bd024": { family: "argent", label: "Xverse", argentApi: "v4" },
  "0x1c0bb51e2ce73dc007601a1e7725453627254016c28f118251a71bbb0507fcb": { family: "argent", label: "OKX", argentApi: "v3", messages: false },
  "0x816dd0297efc55dc1e7559020a3a825e81ef734b558f03c83325d4da7e6253": { family: "braavos", label: "Braavos 1.0.0" },
  "0x2c8c7e6fbcfb3e8e15a46648e8914c6aa1fc506fc1e7fb3d1e19630716174bc": { family: "braavos", label: "Braavos 1.1.0" },
  "0x3957f9f5a1cbfe918cedc2015c85200ca51a5f7506ecb6de98a5207b759bf8a": { family: "braavos", label: "Braavos 1.2.0" },
};

export function classicClass(classHash: string): ClassicClass | null {
  for (const [h, c] of Object.entries(CLASSIC_CLASSES)) if (same(h, classHash)) return c;
  return null;
}

/**
 * The signer setup of an account, as read from chain. Plain JSON (strings, numbers, booleans) so
 * that answers from several RPC providers can be compared as they are.
 */
export interface ClassicSignerState {
  classHash: string;
  /** "hybrid": a pinned hybrid class (never signed classically, except the C3 rescue). */
  family: ClassicFamily | "hybrid" | "unknown";
  label?: string;
  /** STARK public keys that sign for the account (OZ public key, Argent owner, Braavos STARK signers). */
  starkKeys: string[];
  /** Argent: number of owners (0.5 supports several). */
  owners?: number;
  /** Argent: owner signer type (0 = STARK key; others are passkeys, Ethereum or hardware keys). */
  ownerType?: number;
  /** Argent: a guardian or backup guardian is set (two-factor protection). */
  guardian?: boolean;
  /** Braavos: hardware (secp256r1) and passkey (webauthn) signers. */
  strongSigners?: number;
  /** Braavos: multisig threshold (0 = off). */
  multisigThreshold?: number;
}

const read = async (provider: ProviderInterface, address: string, entrypoint: string) =>
  (await provider.callContract({ contractAddress: address, entrypoint, calldata: [] }, "latest")).map((x) => BigInt(x));
const hex = (x: bigint | string) => num.toHex(x);

/** Reads the class and signer setup. Any read that fails throws: the caller refuses to sign. */
export async function readClassicSigner(provider: ProviderInterface, address: string): Promise<ClassicSignerState> {
  const classHash = hex(await provider.getClassHashAt(address, "latest"));
  if (isPinnedAccountClass(classHash)) return { classHash, family: "hybrid", starkKeys: [] };
  const c = classicClass(classHash);
  if (!c) return { classHash, family: "unknown", starkKeys: [] };
  const base = { classHash, family: c.family, label: c.label };
  if (c.family === "openzeppelin") {
    return { ...base, starkKeys: [hex((await read(provider, address, "get_public_key"))[0]!)] };
  }
  if (c.family === "braavos") {
    // get_signers: [n_stark, stark..., n_secp256r1, guids..., n_webauthn, guids...]
    const s = await read(provider, address, "get_signers");
    const nStark = Number(s[0]);
    const nSecp = Number(s[1 + nStark]);
    const nWebauthn = Number(s[2 + nStark + nSecp]);
    if (![nStark, nSecp, nWebauthn].every(Number.isInteger)) throw new Error("unreadable Braavos signer list");
    const threshold = (await read(provider, address, "get_multisig_threshold"))[0]!;
    return { ...base, starkKeys: s.slice(1, 1 + nStark).map(hex), strongSigners: nSecp + nWebauthn, multisigThreshold: Number(threshold) };
  }
  // Argent family. 0.3 (and OKX): one STARK owner, guardian and backup as felts. 0.4 (and Xverse):
  // typed owner, guardian felts. 0.5: owner and guardian lists.
  if (c.argentApi === "v5") {
    const owners = Number((await read(provider, address, "get_owners_guids"))[0]);
    const guardians = Number((await read(provider, address, "get_guardians_guids"))[0]);
    if (owners !== 1) return { ...base, starkKeys: [], owners, guardian: guardians > 0 };
    const ownerType = Number((await read(provider, address, "get_owner_type"))[0]);
    const starkKeys = ownerType === 0 ? [hex((await read(provider, address, "get_owner"))[0]!)] : [];
    return { ...base, starkKeys, owners, ownerType, guardian: guardians > 0 };
  }
  const ownerType = c.argentApi === "v4" ? Number((await read(provider, address, "get_owner_type"))[0]) : 0;
  const starkKeys = ownerType === 0 ? [hex((await read(provider, address, "get_owner"))[0]!)] : [];
  const guardian = (await read(provider, address, "get_guardian"))[0]!;
  const backup = (await read(provider, address, "get_guardian_backup"))[0]!;
  return { ...base, starkKeys, owners: 1, ownerType, guardian: guardian !== 0n || backup !== 0n };
}

/** Why a message (SNIP-12 typed data) is not signed for this class; null when it is. */
export function classicMessageRefusal(classHash: string): string | null {
  const c = classicClass(classHash);
  if (c && c.messages === false) return `${c.label} accounts do not accept message signatures from this wallet (the account's own check rejects them). Transactions work`;
  return null;
}

const SUPPORTED = "OpenZeppelin, Ready / Argent X, Xverse, OKX and Braavos";

/**
 * Why this wallet must not sign for the account with `ecdsaPublicKey` alone, in plain words; null
 * when it can. The key must be the account's only signer, with nothing else (guardian, co-signer,
 * hardware or passkey signer) whose signature the account would also need or accept instead.
 */
export function classicRefusal(s: ClassicSignerState, ecdsaPublicKey: string): string | null {
  switch (s.family) {
    case "hybrid":
      return "this account is upgraded to hybrid: it needs ECDSA and Falcon signatures";
    case "unknown":
      return `this account runs a class this wallet does not know (${s.classHash}). It signs only for ${SUPPORTED} accounts it recognises`;
    case "argent":
      if (s.owners !== undefined && s.owners !== 1) return `this ${s.label} account has ${s.owners} owners. This wallet signs only for accounts with one owner key`;
      if (s.ownerType !== undefined && s.ownerType !== 0) return `this ${s.label} account's owner is not a Starknet key (a passkey, Ethereum or hardware key). This wallet cannot sign for it`;
      if (s.guardian !== false) return `this ${s.label} account has a guardian (two-factor protection), so its transactions also need the guardian's signature. Use your current wallet for it, or remove the guardian there first`;
      break;
    case "braavos":
      if ((s.strongSigners ?? 1) > 0) return `this ${s.label} account has a hardware or passkey signer. This wallet cannot sign for it`;
      if ((s.multisigThreshold ?? 1) !== 0) return `this ${s.label} account is a multisig. This wallet cannot sign for it`;
      break;
    case "openzeppelin":
      break;
    default:
      return "unknown account type";
  }
  if (s.starkKeys.length !== 1) return "could not read a single signing key for this account";
  if (!same(s.starkKeys[0]!, ecdsaPublicKey)) {
    return "the account's signing key on chain is not the key from your recovery words (it may have been changed in another wallet)";
  }
  return null;
}
