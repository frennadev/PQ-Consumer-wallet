# Solana dapps

Aetherbase registers as a Wallet Standard wallet named `AetherBase Solana`. Jupiter, pump.fun, Raydium, and any other app that lists installed wallets will show it. The connected address is the hybrid vault, not an Ed25519 key.

Every spend is rebuilt as a vault transaction. The user signs with Ed25519 and the vault's post-quantum key (Falcon-512, or ML-DSA-44 if that vault was created with it). The relayer pays the network fee and submits, or, for `signTransaction`, signs and returns the bytes so the app can submit.

## Supported

| Method | What happens |
| --- | --- |
| Connect / disconnect | Approval, then the vault address. Disconnect and Settings → Connected sites revoke it. |
| `signAndSendTransaction` | Wrap, review, relayer submits, signature returned. |
| `signTransaction` / `signAllTransactions` | Same wrap and review. The relayer signs and does not broadcast. The app receives the signed transaction. |
| `signMessage` | Ed25519 signature from the vault's signing key. Vault-domain bytes are refused. |
| Plain SOL send | Rewritten as a vault SOL debit. The System program cannot debit the vault. |
| One SPL or Token-2022 transfer | Rewritten as a vault token debit. |
| Other instructions | Wrapped as vault CPI when they fit: at most 8 instructions and 32 accounts each, only the vault as signer. |

## Not supported, and what the wallet says

| Case | Message |
| --- | --- |
| Address lookup table | The vault has to name every account. Ask the app for a transaction without lookup tables. |
| Fee payer is not the vault | Only transactions that spend from the connected vault are wrapped. |
| Another signer | Aetherbase cannot add that signature. |
| v1 packet from the app | Apps should send legacy or v0. Aetherbase uses v1 itself when the wrapped transaction needs it. |
| System debit mixed with other instructions | A plain SOL send can be wrapped. A mix cannot, because Solana will not debit a vault that holds data. |
| Over 8 instructions, 32 accounts, or 4096 bytes | The limit is named in the error. |

`signMessage` does not verify against the vault address. That address is a program-derived account and has no Ed25519 key. Apps that check `nacl.sign.detached.verify(message, signature, vault)` will fail. The signature is from the vault's Ed25519 key, and the approval says so.

After a hybrid Starknet upgrade, paymasters and session keys still do not apply to later Starknet transactions. Sponsored deploy and the upgrade itself run while the account is still a classical OpenZeppelin account.
