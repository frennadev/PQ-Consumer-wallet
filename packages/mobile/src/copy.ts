/**
 * User-facing strings. Fee and holder sentences come from the v0.3.5 relayer
 * catalog. This file never invents treasury copy and never uses the word "mint".
 */
import { HOLDER_COPY, feeLineLabel, statusLine, standardTier, tierShort } from "../../relayer/src/tiers";

export { HOLDER_COPY, feeLineLabel, statusLine, standardTier, tierShort };

export const APP_NAME = "Aetherbase";
export const APP_VERSION = "0.1.0";
export const EXTENSION_PARITY = "0.3.5";

export const COPY = {
  welcomeTitle: "Aetherbase",
  welcomeLede: "A post-quantum vault for Solana. Everyday sends and swaps, with Falcon-512 on every vault spend.",
  createWallet: "Create a new wallet",
  importWallet: "Import an existing wallet",
  backupTitle: "Write down these 24 words",
  backupLede: "Anyone with these words can move the funds. Store them offline. Aetherbase cannot recover them.",
  backupConfirm: "I saved these words",
  passwordTitle: "Set a password",
  passwordLede: "This password unlocks the wallet on this phone. It is not stored in plain text.",
  unlockTitle: "Unlock Aetherbase",
  importLede: "Paste 12 or 24 recovery words, or a Solana private key. An imported key stays Ed25519 and is not post-quantum.",
  receive: "Receive",
  send: "Send",
  swap: "Swap",
  portfolio: "Portfolio",
  activity: "Activity",
  settings: "Settings",
  totalBalance: "Total balance",
  hideBalance: "Hide balance",
  showBalance: "Show balance",
  copyAddress: "Copy address",
  copied: "Copied",
  share: "Share",
  continue: "Continue",
  review: "Review",
  confirm: "Confirm",
  cancel: "Cancel",
  max: "Max",
  scanQr: "Scan QR",
  recipient: "Recipient",
  recipientHint: "Solana address",
  vaultReady: "Hybrid vault ready",
  vaultMissing: "Hybrid vault",
  vaultCreating: "Setting up vault",
  schemeVault: "Ed25519 + Falcon-512",
  schemeImported: "Ed25519. Not post-quantum.",
  createVault: "Set up hybrid vault",
  createVaultLede: "Set up the hybrid vault so everyday spends can be sponsored.",
  vaultSetupHint: "Ed25519 + Falcon-512. Set up once, then every spend uses both keys.",
  networkFeeRelayer: "Paid by the relayer",
  networkFeeSelf: "Paid by this account",
  emptyActivity: "No transactions yet.",
  emptyTokens: "SOL and tokens you hold will show here.",
  getStarted: "Get started with your vault",
  getStartedLede: "Receive SOL, import a wallet, or set up the hybrid vault.",
  receiveSol: "Receive SOL",
  seekerMwa: "Mobile Wallet Adapter 2.0",
  seekerSeed: "Solana Mobile Seed Vault",
  seekerPending: "Solana Seeker · Coming soon",
  securityRecovery: "Security & Recovery",
  securityRecoveryLede: "Reveal recovery words with this phone's password.",
  relayerReady: "Aetherbase relayer",
  versionFooter: (_platform: string) => `Aetherbase v${APP_VERSION} · Android`,
  tokenAddress: "Token address",
  unverified: "Unverified token, check the address before you swap.",
  sell: "Sell",
  buy: "Buy",
  youPay: "You pay",
  youReceive: "You receive",
  feePreview: "Fee preview",
  sponsorship: "Sponsorship",
} as const;

/** Guard used by tests: no user-facing string may contain the forbidden word. */
export function userFacingCopy(): string[] {
  return [
    ...Object.values(COPY).filter((value) => typeof value === "string"),
    COPY.versionFooter("Android"),
    HOLDER_COPY.symbol,
    HOLDER_COPY.swapInto,
    HOLDER_COPY.yourTier,
    HOLDER_COPY.unavailable,
    HOLDER_COPY.highest,
    HOLDER_COPY.perksTitle,
    HOLDER_COPY.freeUnlocked,
    HOLDER_COPY.freeFee,
    HOLDER_COPY.relayerPays,
    HOLDER_COPY.chainFee,
    statusLine(standardTier()),
    tierShort(standardTier()),
    feeLineLabel(80),
  ];
}
