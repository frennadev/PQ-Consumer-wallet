import { SOLANA_PROGRAM_ID, SYSTEM_PROGRAM, TOKEN_2022_PROGRAM, TOKEN_PROGRAM, WSOL } from "../../../extension/src/shared/solana-net";
import { SWAP_LOADED_DATA } from "../../../extension/src/shared/solana-swap";
import { b58decode, b58encode, cpiAction, findPursePda } from "../../../extension/src/shared/solana-vault";
import { compileV1, V1_COMPUTE_UNITS, V1_LOADED_DATA } from "../../../extension/src/shared/solana-v1";
import { formatToken } from "../../../extension/src/shared/solana-ux";
import type { VaultKeys } from "../crypto/keys";
import { vaultOverview } from "./overview";
import { relay } from "./relayer";
import { buildHolderProof } from "./holder";
import { rpc } from "./rpc";
import { compileSigned, purseNeedsSeed } from "./vault";
import type { Preview } from "./vault";

export async function closeTokenAccount(keys: VaultKeys, mint: string): Promise<{ preview: Preview; signature: string }> {
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)) throw new Error("That is not a token address.");
  const overview = await vaultOverview(keys.address);
  if (!overview.exists) throw new Error("this vault is not on chain yet");
  let found: { address: string; program: string; amount: bigint; lamports: bigint } | null = null;
  for (const programId of [TOKEN_PROGRAM, TOKEN_2022_PROGRAM]) {
    const page = await rpc<{
      value: { pubkey: string; account: { lamports?: number; data: { parsed?: { info?: { mint?: string; tokenAmount?: { amount?: string } } } } } }[];
    }>("getTokenAccountsByOwner", [overview.address, { programId }, { encoding: "jsonParsed" }]);
    for (const row of page.value ?? []) {
      const info = row.account?.data?.parsed?.info;
      if (info?.mint !== mint) continue;
      found = {
        address: row.pubkey,
        program: programId,
        amount: BigInt(info.tokenAmount?.amount || "0"),
        lamports: BigInt(row.account.lamports ?? 0),
      };
    }
  }
  if (!found) throw new Error("This vault has no token account for that token.");
  const wrapped = mint === WSOL;
  if (!wrapped && found.amount !== 0n) throw new Error("Send the tokens before closing the account. The rent comes back only when it is empty.");
  const vault = keys.vault;
  const purse = findPursePda(vault).address;
  const ata = b58decode(found.address);
  const program = b58decode(found.program);
  const action = cpiAction(
    [
      {
        program,
        data: Uint8Array.of(9),
        accounts: [
          { key: ata, signer: false, writable: true },
          { key: purse, signer: false, writable: true },
          { key: vault, signer: true, writable: false },
        ],
      },
    ],
    [vault, ata, purse, program],
  );
  const seedPurse = await purseNeedsSeed(purse);
  const seedLamports = 890_880n;
  const bytes = await compileSigned(
    keys,
    [{ nonce: BigInt(overview.nonce), action }],
    false,
    ({ feePayer, blockhash, datas }) => {
      const system = b58decode(SYSTEM_PROGRAM);
      const vaultProgram = b58decode(SOLANA_PROGRAM_ID);
      const seed = new Uint8Array(12);
      new DataView(seed.buffer).setUint32(0, 2, true);
      new DataView(seed.buffer).setBigUint64(4, seedLamports, true);
      const instructions = seedPurse ? [{ program: system, accounts: [feePayer, purse], data: seed }] : [];
      instructions.push({ program: vaultProgram, accounts: [vault, ata, purse, program], data: datas[0]! });
      return compileV1({
        signers: [feePayer],
        writableUnsigned: [vault, ata, purse].filter((key) => b58encode(key) !== b58encode(feePayer)),
        readonlyUnsigned: [program, vaultProgram, system].filter((key) => b58encode(key) !== b58encode(feePayer)),
        blockhash,
        instructions,
        computeUnitLimit: V1_COMPUTE_UNITS,
        loadedAccountsDataSizeLimit: found!.program === TOKEN_2022_PROGRAM ? SWAP_LOADED_DATA : V1_LOADED_DATA,
      });
    },
  );
  const signature = await relay(bytes, buildHolderProof(keys));
  return {
    preview: {
      lines: [
        { label: "Action", value: wrapped ? "Close wrapped SOL" : "Close token account" },
        { label: "Rent", value: `${formatToken(found.lamports, 9, 9)} SOL` },
      ],
      signatures: overview.scheme === "mldsa" ? ["ML-DSA-44"] : ["Ed25519", "Falcon-512"],
      feePayer: "Relayer submits this",
    },
    signature,
  };
}
