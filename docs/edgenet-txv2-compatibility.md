# Consumer-wallet TxV2 compatibility on Solana Edgenet

This note records what breaks for a consumer wallet on Solana Edgenet when transactions use the SIMD-0759 v2 format, and how Aetherbase handles each case. It sticks to the SIMD texts, live Edgenet RPC reads, this repository, and unit-test results. It does not add benchmark numbers.

Edgenet (`https://edgenet.solana.com`) reports `solana-core` 5.0.0-alpha.2. Feature accounts `TxV2Dev111111111111111111111111111111111111` and SIMD-0742 (`8KTXNkRZFexjDHadwxurDbhuchNWptwkzPxVTgVDCMy9`) are present and activated at slot 0. Mainnet vault spends are unchanged.

## TxV2 transaction-ID parsing

A v2 packet starts with version byte `0x82`. Signatures sit at the tail as typed entries:

| Scheme | Bytes |
| --- | ---: |
| `0x00` Ed25519 | 65 (`scheme || 64-byte signature`) |
| `0x01` ML-DSA-44 | 3,734 (`scheme || bump || 1,312-byte public key || 2,420-byte signature`) |

SIMD-0759 says RPC providers and indexers should no longer assume that a transaction's first signature is a 64-byte Ed25519 signature, or that it uniquely identifies the transaction.

The confirmed transfer `66a1d858a2d023dd64f71dfe62b4895b746c940f1cc98399a6d0fd3be065b8bb` is still readable on Edgenet. `getTransaction` with `encoding: "json"` and `maxSupportedTransactionVersion: 2` returns `transaction.signatures[0]` as a 5,099-character base58 string. Decoding that string yields 3,734 bytes, scheme `1`, bump `254`. That blob is the typed signature, not the transaction id.

Aetherbase names a v2 transaction by `BLAKE3("solana-tx-message-v1" || message)`, written as 64 lowercase hex characters (`edgenetTxId` in `packages/kit/src/edgenet.ts`). `parseV2` walks the SIMD-0385 message, then reads each typed signature by its scheme byte. `edgenetTxIdFromPacket` hashes the message. `rejectSignatureAsTxId` exists so tests can prove the first signature is not used as the id.

Edgenet RPC facts checked against that cluster on 2026-12-21:

- `getSignaturesForAddress` returns the 64-character hex id for v2 rows. Classic rows still return a base58 signature. The fee payer of the confirmed transfer currently lists both forms.
- `getTransaction` and `getSignatureStatuses` accept the hex id and the base58 index key (the 32-byte id followed by 32 `0xff` bytes).
- `getBlock` with `transactionDetails: "signatures"` returns the index key, not the hex id.
- `getTransaction` without `maxSupportedTransactionVersion`, or with `0` or `1`, fails with RPC error `-32015` and asks for version `2`.
- `jsonParsed` reads of that v2 transaction succeed when version `2` is requested. `signatures[0]` is still the typed-signature string.

`normalizeEdgenetTxId` keeps a hex id, converts an index key to hex, leaves a classic 64-byte signature as base58, and rejects an ML-DSA-44 typed-signature string. Submission, status polling (`solanaStatus`), Activity history, and Edgenet explorer links all go through that id. Explorer links use `https://explorer.solana.com/tx/<id>?cluster=custom&customUrl=https%3A%2F%2Fedgenet.solana.com`.

## Off-curve ATA derivation (`allowOwnerOffCurve`)

An ML-DSA-44 typed-signer address is a System Program PDA. SIMD-0759 requires that address to be off-curve. `@solana/spl-token` `getAssociatedTokenAddress` defaults `allowOwnerOffCurve` to `false` and throws `TokenOwnerOffCurveError` for those owners.

Aetherbase derives ATAs with `findProgramAddress` on seeds `[owner, tokenProgram, mint]`. That path does not require the owner to be on-curve. The helpers in `packages/kit/src/ata.ts` and `packages/extension/src/shared/solana-vault.ts` take `allowOwnerOffCurve` and default it to `true`, which is required for ML-DSA-44 owners and for vault PDAs. Passing `false` rejects an off-curve owner. Token-2022 uses the Token-2022 program id in the same seeds. Existing vault callers keep the same three-argument form and therefore allow off-curve owners.

The Edgenet migration builder creates the destination ATA with `allowOwnerOffCurve: true`.

## Loaded-accounts data limit for SPL and ATA transactions

SIMD-0385, which v2 reuses, treats an unset loaded-accounts data size as `0`. A v2 packet that omits config bit 3 therefore fails when the runtime loads account data.

Aetherbase sets config bits 2 and 3 on every Edgenet v2 packet: a compute-unit limit and a loaded-accounts data size. Native SOL transfers request `loadedAccountsDataSizeLimit = 65_536` (`EDGENET_LOADED_DATA`). The confirmed native transfer requests `computeUnitLimit` 10,000 and `loadedAccountsDataSizeLimit` 65,536 in `transactionConfig`. Those are the request values stored on the transaction, not a measured runtime cost. ComputeBudget instructions are not the v2 config path.

Live Edgenet testing on 2026-12-21 found that 65,536 is too small once SPL Token, Token-2022, or the Associated Token Account program is loaded. A SOL-only migration finalized with that 65,536-byte request. The same migration path with SOL plus SPL and Token-2022 failed simulation and preflight with `MaxLoadedAccountsDataSizeExceeded` and `loadedAccountsDataSize: 65536`. Raising the request to `1_048_576` (1 MiB) made that token packet simulate cleanly.

`compileV2` now requests `EDGENET_TOKEN_LOADED_DATA` (`1_048_576`) whenever an instruction invokes SPL Token, Token-2022, or the ATA program. Migration packets use the same rule, so a token migration and a standard Edgenet SPL send both carry the higher limit. SOL-only packets keep 65,536.

## SIMD-0385 / SIMD-0759 instruction header layout

v2 is the SIMD-0385 v1 message with version byte `130` and typed signatures in place of 64-byte signatures. After the address list and config values, the packet stores:

1. One 4-byte header per instruction: `program_id_index` (`u8`), `num_accounts` (`u8`), `data_len` (`u16` little-endian).
2. Then every instruction payload: account indexes, then data.

Headers are grouped. Payloads are grouped. A decoder that expects legacy compact-u16 instruction encoding, or that reads signatures before the message, will mis-parse a v2 packet.

`compileEdgenetTransfer` and `compileV2` write that layout. `compileV2` is covered by a unit test that reproduces the confirmed Edgenet transfer message and hex id. The migration builder uses the same compiler for several instructions in one packet.

## 8 KB and 12 KB transaction budgets

| Limit | Where it applies |
| --- | --- |
| 1,232 bytes | Legacy and v0 |
| 4,096 bytes | v1 / v2 without SIMD-0742 |
| 8,192 bytes | SIMD-0742, active on Edgenet. `V2_PACKET` in this wallet |
| 12,288 bytes | SIMD-0784 proposal. Not active on Edgenet |

SIMD-0759 sizes one ML-DSA-44 typed signature at 3,734 bytes and one Ed25519 typed signature at 65 bytes. v2 has no address lookup tables, so every account is 32 bytes inline.

What this wallet builds, and what the packet limit implies from those sizes alone:

- **Single ML-DSA-44 SOL transfer.** One 3,734-byte typed signature plus a short message. The confirmed fixture packet is 3,898 bytes, inside 8,192.
- **2-of-2 ML-DSA-44.** Two ML-DSA-44 entries are 7,468 bytes before the message. SIMD-0759 and the 8,192-byte Edgenet cap leave little room for accounts and instructions. A 12,288-byte cap would leave more message room. This wallet does not send a 2-of-2 ML-DSA-44 packet today.
- **Gasless sponsored send.** A sponsor that pays the fee is a second signer. If both the sponsor and the user are ML-DSA-44, the packet carries two 3,734-byte entries and hits the same 8 KB pressure. If the user is ML-DSA-44 and the sponsor is Ed25519, the signatures are 3,734 + 65 bytes. Edgenet native sends in this wallet are self-paid: the ML-DSA-44 address is the fee payer.
- **ATA + SPL transfer.** An ML-DSA-44 owner still pays one 3,734-byte signature. Create-ATA plus TransferChecked add account keys and instruction bytes on top of that signature. The one-click migration packs SOL, SPL Token, and Token-2022 moves into one v2 packet and refuses the packet if it would exceed 8,192 bytes.
- **Ed25519 to ML-DSA-44 migration.** If the Ed25519 wallet pays the fee, the packet carries one 65-byte Ed25519 typed signature. If the ML-DSA-44 wallet pays, the packet carries one ML-DSA-44 entry and one Ed25519 entry (3,734 + 65). Both cases stay inside the 8,192-byte Edgenet cap for the instruction sets this builder emits. Unit tests assert that size bound. They do not claim a measured compute-unit count.

## One-click Edgenet migration

In Edgenet mode only, the home screen offers **Migrate wallet to ML-DSA-44**. The builder moves SOL and discovered SPL / Token-2022 balances from the account's Ed25519 address (`m/44'/501'/${index}'/0'`) to the ML-DSA-44 typed-signer address in one v2 transaction. Destination ATAs use `allowOwnerOffCurve: true`. The review shows the source, destination, token list, fee, and packet size in bytes before signing. Activity records the hex id with an ML-DSA-44 badge. Mainnet screens do not show this action.

Edgenet's public RPC does not implement `getTokenAccountsByOwner` or `getProgramAccounts` (both return `-32601` Method not found). Discovery reads known mint ATAs, then token accounts named in recent `getTransaction` results for the Ed25519 address. Live rent reads on the same cluster return 890,880 lamports for a 0-byte account and 2,039,280 lamports for a 165-byte account.

## Tests

- `packages/kit/test/edgenet.test.ts`: confirmed transfer message, limits, and hex id.
- `packages/kit/test/edgenet-txv2.test.ts`: typed-signature parsing, id normalization, off-curve ATA derivation, migration packet layout and size, and the 1,048,576-byte loaded-data request on token packets.
- `packages/extension/test/edgenet-compat.test.ts`: explorer links, history ids, extension ATA helper, migration builder, ML-DSA-44 badge, and the higher loaded-data limit on a token migration packet.
- `packages/extension/test/edgenet.live.test.ts`: live transfer, skipped unless `LIVE=1`.
