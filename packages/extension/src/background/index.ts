// MV3 service worker: routes messages from the extension's own pages (popup, approval window) and
// from content scripts (dapps). Secrets never leave this context.
import * as wallet from "./wallet.js";
import * as dapp from "./dapp.js";
import { assertDappCallsAllowed } from "./policy.js";
import * as store from "./store.js";
import { WrongPasswordError } from "./vault.js";
import type { TypedData } from "starknet";
import type { TxNote } from "../shared/types.js";
import { formatUnits } from "../shared/format.js";
import { IS_MAINNET } from "../shared/types.js";
import { findTokens } from "./discover.js";
import * as staking from "./staking-chain.js";
import * as solana from "./solana.js";
import * as edgenet from "./edgenet.js";
import * as vector from "./vector.js";
import * as activity from "./activity.js";
import * as xlayer from "./xlayer.js";
import * as imported from "./imported.js";
import * as bridge from "./bridge.js";
import { isImportedAccount } from "../shared/types.js";

const EXT_ORIGIN = `chrome-extension://${chrome.runtime.id}`;

// ---------------------------------------------------------------- lifecycle

// Threat model C3: look for bootstrap-exposed accounts on start and every minute (the shortest
// alarm period Chrome 116+ allows), so the badge and a system notification warn the user even if
// they never open the popup. One or two RPC reads per account per minute.
const EMERGENCY_ALARM = "emergency-check";
const startEmergencyChecks = async () => {
  await chrome.alarms.create(EMERGENCY_ALARM, { periodInMinutes: 1 });
  await wallet.checkEmergencies();
};
// The worker can restart without onStartup/onInstalled (e.g. after an update): make sure the
// alarm exists whenever it loads.
chrome.alarms.get(EMERGENCY_ALARM).then((a) => { if (!a) startEmergencyChecks(); }).catch(() => {});
chrome.notifications?.onClicked.addListener((id) => {
  if (id.startsWith("emergency:")) chrome.tabs.create({ url: chrome.runtime.getURL("popup.html") });
});

async function lockAndWipe() {
  solana.wipeImportedKey();
  await imported.wipeImportedSecretsFromMemory();
  await wallet.lock();
}

chrome.runtime.onStartup.addListener(() => { void lockAndWipe(); startEmergencyChecks(); });
chrome.runtime.onInstalled.addListener(() => { startEmergencyChecks(); });
chrome.alarms.onAlarm.addListener(async (a) => {
  if (a.name === "autolock") {
    await lockAndWipe();
    await dapp.broadcastAccounts();
  }
  if (a.name === EMERGENCY_ALARM) await wallet.checkEmergencies();
});

// ---------------------------------------------------------------- UI RPC (extension pages only)

/** Remembers what a transaction this wallet sent was for, to label it in the history. Never fails the call. */
const note = (accountId: string, hash: string | null | undefined, label: string, extra: Omit<TxNote, "hash" | "accountId" | "label" | "at"> = {}) => {
  if (hash) store.addTxNote({ hash, accountId, label, at: Date.now(), kind: "call", ...extra }).catch(() => {});
};
/** Approval id -> the quote prepared for it (approvalConfirm sends only that one). */
const approvalQuotes = new Map<string, string>();
/** What each prepared send moves, kept until it is signed or dropped. */
const pendingSends = new Map<string, { accountId: string; label: string; extra: Omit<TxNote, "hash" | "accountId" | "label" | "at"> }>();
const hostOf = (origin: string) => { try { return new URL(origin).host; } catch { return origin; } };

const ui: Record<string, (p: any) => Promise<unknown> | unknown> = {
  state: ({ balances }) => wallet.publicState(!!balances),
  generateWords: () => wallet.generateWords(),
  initVault: ({ words, password, createAccount }) => wallet.initVault(words, password, createAccount),
  unlock: async ({ password }) => { await wallet.unlock(password); await dapp.broadcastAccounts(); },
  lock: async () => { await lockAndWipe(); await dapp.broadcastAccounts(); },
  reset: async () => { await lockAndWipe(); await wallet.resetWallet(); },
  createAccount: () => wallet.createNewAccount(),
  importAccount: ({ address, profile, label }) => wallet.importAccount(address, profile, label),
  discover: () => wallet.discoverCreatedAccounts(),
  select: async ({ id }) => { await store.setLocal("selectedId", id); await dapp.broadcastAccounts(); },
  rename: ({ id, label }) => store.updateAccount(id, { label: String(label).slice(0, 40) }),
  removeAccount: async ({ id, password }) => {
    const accounts = await store.getAccounts();
    const target = accounts.find((a) => a.id === id);
    if (target && isImportedAccount(target)) {
      if (!password) throw new Error("Enter your password to remove this imported account. You need your own backup of the key.");
      await wallet.removeImportedSecret(String(id), String(password));
    }
    // Only from this wallet's list: the account stays on chain and can be added again from the words.
    const rest = (await store.getAccounts()).filter((a) => a.id !== id);
    await store.setAccounts(rest);
    if ((await store.getLocal("selectedId")) === id) await store.setLocal("selectedId", rest[0]?.id ?? null);
    await store.dropBalances(String(id)).catch(() => {});
    await dapp.broadcastAccounts();
  },
  importPreviewKey: ({ privateKey }) => imported.previewImportKey(String(privateKey ?? "")),
  importPreviewWords: ({ mnemonic }) => imported.previewImportWords(String(mnemonic ?? "")),
  importSave: ({ password, privateKey, mnemonic, kind, index, label, fromWelcome }) => imported.saveImportedAccount({
    password: String(password ?? ""),
    privateKey: String(privateKey ?? ""),
    mnemonic: String(mnemonic ?? ""),
    kind: kind === "solflare" ? "solflare" : "phantom",
    index: Number(index) || 0,
    label: String(label ?? ""),
    fromWelcome: fromWelcome === true,
  }),
  attachWords: ({ words, password }) => wallet.attachRecoveryWords(String(words ?? ""), String(password ?? "")),
  importMoveArm: async ({ accountId, vaultAccountId }) => {
    const secret = await imported.loadPersistedImport(String(accountId ?? ""));
    try {
      solana.armImportedProtect(secret);
      const from = (await store.getAccounts()).find((row) => row.id === accountId)?.solanaAddress ?? "";
      const vaultId = String(vaultAccountId || "");
      const vaultAcc = (await store.getAccounts()).find((row) => row.id === vaultId && row.origin !== "imported-solana");
      const overview = vaultAcc ? await solana.solanaOverview(vaultAcc.keyIndex, vaultAcc.id) : { address: "", exists: false };
      return { from, vault: overview.address, vaultReady: !!overview.exists, vaultAccountId: vaultAcc?.id ?? "" };
    } finally {
      secret.fill(0);
    }
  },
  inspect: ({ id }) => wallet.inspect(id),
  balancesOf: ({ address }) => wallet.balancesOf(String(address)),
  usdPrices: () => wallet.usdPrices(),
  otherTokens: ({ id, cached }) => (cached ? wallet.cachedOtherTokens(String(id)) : wallet.otherTokens(String(id))),
  lookupToken: ({ id, address }) => wallet.lookupToken(String(id), String(address)),
  addToken: ({ id, address }) => wallet.addCustomToken(String(id), String(address)),
  removeToken: ({ id, token }) => wallet.removeCustomToken(String(id), String(token)),
  customTokens: ({ id }) => wallet.listCustomTokens(String(id)),
  findTokens: async ({ query, kind }) => {
    if (!IS_MAINNET) throw new Error("Token search is available on mainnet. On Sepolia, paste the token's contract address.");
    return findTokens(String(query ?? ""), kind === "community" ? "community" : "popular");
  },
  swapFeeReserve: ({ id }) => wallet.swapFeeReserve(String(id)),
  maxSwap: ({ id, buyToken, slippage }) => wallet.maxSwap(String(id), String(buyToken), Number(slippage)),
  quoteSwap: ({ id, sellToken, buyToken, sellAmountWei, slippage }) =>
    wallet.quoteSwap(String(id), String(sellToken), String(buyToken), String(sellAmountWei), Number(slippage)),
  bridgeQuote: ({ fromId, toId, amount, starknetAddress, solanaAddress }) =>
    bridge.quoteBridge({ fromId: String(fromId ?? ""), toId: String(toId ?? ""), amount: String(amount ?? ""), starknetAddress: String(starknetAddress ?? ""), solanaAddress: String(solanaAddress ?? "") }),
  bridgePrepare: async ({ quoteId, accountId, index, starknetAddress, solanaAddress }) => {
    const prepared = await bridge.prepareBridge({ quoteId: String(quoteId ?? ""), accountId: String(accountId ?? ""), index: Number(index) || 0, starknetAddress: String(starknetAddress ?? ""), solanaAddress: String(solanaAddress ?? "") });
    if (prepared.starknet?.prepId) {
      pendingSends.set(prepared.starknet.prepId, {
        accountId: String(accountId ?? ""),
        label: `Bridged ${prepared.quote.from.symbol} to ${prepared.quote.to.chain === "solana" ? "Solana" : "Starknet"}`,
        extra: { kind: "call" },
      });
    }
    return prepared;
  },
  bridgeSendSolana: ({ holdId }) => bridge.sendBridgeSolana(String(holdId ?? "")),
  bridgeDrop: ({ holdId }) => { bridge.dropBridgeHold(String(holdId ?? "")); },
  bridgeStatus: ({ id, hash }) => bridge.bridgeStatus({ id: String(id ?? ""), hash: hash ? String(hash) : undefined }),
  prepareSwap: async ({ id, quoteId, slippage }) => {
    const q = await wallet.prepareSwap(String(id), String(quoteId), Number(slippage));
    pendingSends.set(q.prepId, { accountId: String(id), label: q.historyLabel, extra: { kind: "swap", token: wallet.tokenKey(q.sellToken), amount: q.sellAmount, inToken: wallet.tokenKey(q.buyToken) } });
    return q;
  },
  prepareMigration: ({ id, acceptDroppedProtections }) => wallet.prepareMigration(id, !!acceptDroppedProtections),
  runMigration: async ({ id, prepId }) => {
    const r = await wallet.runMigration(id, prepId);
    note(id, r?.txHash, "Hybrid upgrade");
    return r;
  },
  // The post-upgrade test transfer: its own review and confirmation, sent once per account.
  testTransferStatus: ({ id }) => wallet.testTransferStatus(String(id)),
  prepareTestTransfer: ({ id }) => wallet.prepareTestTransfer(String(id)),
  runTestTransfer: async ({ id, prepId }) => {
    const h = await wallet.runTestTransfer(String(id), String(prepId));
    note(String(id), h, "Hybrid test transfer");
    return h;
  },
  prepareHandover: ({ address }) => wallet.prepareHandover(address),
  finishHandover: async ({ address, keyIndex, txHash, label }) => {
    const r = await wallet.finishHandover(address, Number(keyIndex), txHash, label);
    note(r.accountId, txHash, "Hybrid upgrade");
    return r;
  },
  resumeVerification: ({ id }) => wallet.resumeVerification(id),
  migrationProgress: () => store.getLocal("migration"),
  clearMigrationProgress: () => store.setLocal("migration", null),
  estimateDeploy: ({ id }) => wallet.estimateDeploy(id),
  activate: async ({ id }) => { note(id, await wallet.activateNewAccount(id), "Deployed account"); },
  activateSponsored: async ({ id }) => { note(id, await wallet.activateSponsored(id), "Sponsored deploy"); },
  paymasterAvailable: () => wallet.paymasterAvailable(),
  upgradeSponsored: async ({ id }) => { note(id, await wallet.upgradeSponsored(id), "Sponsored upgrade"); },
  warmSend: ({ id }) => wallet.warmSend(String(id)),
  recentRecipients: ({ id }) => wallet.recentRecipients(String(id)),
  checkRecipient: ({ id, to }) => wallet.checkRecipient(String(id), String(to)),
  maxSendable: async ({ id, token }) => {
    const builtin = token === "STRK" || token === "ETH";
    const info = builtin ? null : await wallet.otherTokenForSend(String(id), String(token));
    return wallet.maxSendable(String(id), builtin ? token : info!.token);
  },
  prepareSend: async ({ id, token, to, amountWei, decimals }) => {
    const builtin = token === "STRK" || token === "ETH";
    const info = builtin ? { token, symbol: token, decimals: 18 } : await wallet.otherTokenForSend(id, String(token));
    // The popup turned the typed amount into base units with these decimals: they must be the
    // contract's, or the amount sent is off by powers of ten.
    if (decimals != null && Number(decimals) !== info.decimals) throw new Error(`The wallet could not confirm ${info.symbol}'s decimals. Go back and select the token again.`);
    const amount = BigInt(amountWei);
    const q = await wallet.prepareTransfer(id, builtin ? token : info.token, String(to), amount, info.decimals, info.symbol);
    pendingSends.set(q.prepId, {
      accountId: id,
      label: `Sent ${formatUnits(amount, info.decimals, 6)} ${info.symbol}`,
      extra: { kind: "send", token: builtin ? token : wallet.tokenKey(info.token), amount: amount.toString(), to: String(to).trim() },
    });
    return q;
  },
  // Staking (staking-chain.ts), signed with the account's own signer like sends.
  stakingOverview: ({ id, fresh }) => staking.overview(String(id), !!fresh),
  stakingValidators: () => staking.validators(),
  stakingWithdrawals: ({ id }) => staking.withdrawals(String(id)),
  stakingSaved: ({ id }) => staking.savedOverview(String(id)),
  stakingRescan: ({ id }) => staking.rescan(String(id)),
  stakingMax: ({ id, target }) => staking.maxStake(String(id), target, (calls) => wallet.prepareInvoke(String(id), calls)),
  prepareStaking: async ({ id, action }) => {
    const q = await staking.prepare(String(id), action, (calls) => wallet.prepareInvoke(String(id), calls));
    pendingSends.set(q.prepId, { accountId: String(id), label: q.historyLabel, extra: { kind: "call" } });
    return q;
  },
  // Sends once per prepId: a second call (double click, second window) gets the same hash back.
  // The history note is written after signing and before submitting, so a transaction whose
  // submission got no answer is still listed and followed (never sent twice by a "try again").
  send: async ({ prepId, ecdsaOnly }) => {
    const meta = pendingSends.get(prepId);
    let noted: string | null = null;
    const saveNote = async (hash: string) => {
      if (!meta || !pendingSends.delete(prepId)) return;
      noted = hash;
      await store.addTxNote({ hash, accountId: meta.accountId, label: meta.label, at: Date.now(), kind: "call", ...meta.extra }).catch(() => {});
    };
    try {
      return await wallet.sendPrepared(prepId, saveNote, { ecdsaOnly: ecdsaOnly === true });
    } catch (e) {
      pendingSends.delete(prepId);
      if (noted) await store.removeTxNote(noted).catch(() => {}); // refused by the node: nothing was sent
      throw e;
    }
  },
  pendingStatus: ({ id, hash }) => wallet.pendingStatus(String(id), hash ? String(hash) : undefined),
  drop: ({ prepId }) => { pendingSends.delete(prepId); return wallet.dropPrepared(prepId); },
  history: ({ id, count, older, cached }) => wallet.accountHistory(id, Math.min(600, Math.max(1, Number(count) || 25)), !!older, !!cached),
  prepareRotation: ({ id }) => wallet.prepareRotation(id),
  runRotation: async ({ id, prepId, nextIndex }) => { const h = await wallet.runRotation(id, prepId, nextIndex); note(id, h, "Rotated keys"); return h; },
  upgradeToV2Available: ({ id }) => wallet.upgradeToV2Available(id),
  prepareUpgradeToV2: ({ id }) => wallet.prepareUpgradeToV2(id),
  runUpgradeToV2: async ({ id, prepId }) => { const h = await wallet.runUpgradeToV2(id, prepId); note(id, h, "Account updated"); return h; },
  prepareRollback: ({ id, password }) => wallet.prepareRollback(id, password),
  runRollback: async ({ id, prepId }) => { const h = await wallet.runRollback(id, prepId); note(id, h, "Returned to classical"); return h; },
  revealWords: ({ password }) => wallet.revealWords(password),
  setSettings: async ({ settings }) => {
    const s = await store.saveSettings(settings ?? {});
    await wallet.touchAutoLock();
    return s;
  },
  disconnect: ({ origin }) => dapp.disconnect(origin),
  xlayerOverview: ({ index, accountId }) => xlayer.xlayerOverview(Number(index) || 0, String(accountId ?? "")),
  xlayerPrepareSend: ({ index, accountId, token, to, amountRaw }) => xlayer.prepareSend(Number(index) || 0, String(accountId ?? ""), String(token ?? ""), String(to ?? ""), String(amountRaw ?? "0")),
  xlayerQuote: ({ accountId, index, tokenIn, tokenOut, amountRaw, slippageBps }) => xlayer.quoteSwap(String(accountId ?? ""), Number(index) || 0, String(tokenIn ?? ""), String(tokenOut ?? ""), String(amountRaw ?? "0"), Number(slippageBps) || 50),
  xlayerPrepareSwap: ({ index, accountId, tokenIn, tokenOut, amountRaw, slippageBps, quote }) => xlayer.prepareSwap(Number(index) || 0, String(accountId ?? ""), String(tokenIn ?? ""), String(tokenOut ?? ""), String(amountRaw ?? "0"), Number(slippageBps) || 50, quote),
  xlayerSend: ({ holdId }) => xlayer.sendHeld(String(holdId ?? "")),
  xlayerDrop: ({ holdId }) => { xlayer.dropHeld(String(holdId ?? "")); },
  xlayerTrending: () => xlayer.trending(),
  xlayerLookup: ({ address }) => xlayer.lookupToken(String(address ?? "")),
  xlayerSearch: ({ query }) => xlayer.searchTokens(String(query ?? "")),
  xlayerChart: ({ address }) => xlayer.tokenChart(String(address ?? "")),
  xlayerActivity: ({ accountId, index }) => xlayer.listActivity(String(accountId ?? ""), Number(index) || 0),
  xlayerAddToken: ({ accountId, address }) => xlayer.addWatchedToken(String(accountId ?? ""), String(address ?? "")),
  xlayerPqStatus: ({ index }) => import("./xlayer-pq.js").then((m) => m.pqStatus(Number(index) || 0)),
  xlayerPrepareUpgrade: ({ index, accountId }) => import("./xlayer-pq.js").then((m) => m.prepareUpgrade(Number(index) || 0, String(accountId ?? ""))),
  xlayerUpgrade: ({ holdId }) => import("./xlayer-pq.js").then((m) => m.runUpgrade(String(holdId ?? ""))),
  xlayerDropUpgrade: ({ holdId }) => { void import("./xlayer-pq.js").then((m) => m.dropUpgrade(String(holdId ?? ""))); },
  solanaOverview: async ({ index, accountId }) => {
    if (await imported.importedAccount(String(accountId ?? ""))) return imported.importedOverview(String(accountId ?? ""));
    return solana.solanaOverview(Number(index) || 0, String(accountId ?? ""));
  },
  solanaPrepare: async ({ index, to, sol, accountId, mint }) => {
    if (await imported.importedAccount(String(accountId ?? ""))) return imported.prepareImportedTransfer(String(accountId ?? ""), String(to ?? ""), String(sol ?? ""), String(mint ?? ""));
    return solana.prepareSolTransfer(Number(index) || 0, String(to ?? ""), String(sol ?? ""), String(accountId ?? ""), String(mint ?? ""));
  },
  solanaCreate: ({ index, accountId, scheme }) => solana.createVault(
    Number(index) || 0,
    String(accountId ?? ""),
    scheme === "mldsa" || scheme === "falcon" ? scheme : undefined,
  ),
  pickMoveVault: () => solana.pickMoveVault(),
  solanaSend: async ({ holdId }) => {
    if (imported.isImportedHold(String(holdId ?? ""))) return imported.sendImportedHold(String(holdId ?? ""));
    return solana.sendHeld(String(holdId ?? ""));
  },
  solanaDrop: ({ holdId }) => { imported.dropImportedHold(String(holdId ?? "")); solana.dropHeld(String(holdId ?? "")); },
  solanaPrepareSwap: async ({ index, accountId, sol, slippageBps, quote, inputMint, outputMint }) => {
    if (await imported.importedAccount(String(accountId ?? ""))) return imported.prepareImportedSwap(String(accountId ?? ""), String(sol ?? ""), Number(slippageBps) || 50, quote, String(inputMint ?? ""), String(outputMint ?? ""));
    return solana.prepareSolSwap(Number(index) || 0, String(accountId ?? ""), String(sol ?? ""), Number(slippageBps) || 50, quote, String(inputMint ?? ""), String(outputMint ?? ""));
  },
  solanaRecover: async ({ index, accountId }) => {
    if (await imported.importedAccount(String(accountId ?? ""))) return { swept: false };
    return solana.recoverSignerLeftover(Number(index) || 0, String(accountId ?? ""));
  },
  solanaKeyState: async ({ accountId, index }) => {
    const acc = await imported.importedAccount(String(accountId ?? ""));
    if (acc) return { address: acc.solanaAddress ?? "", identityIndex: 0, signingIndex: 0, recoveryIndex: null, pending: null, nextIndex: 1 };
    return solana.solanaKeyState(String(accountId ?? ""), Number(index) || 0);
  },
  solanaPrepareKey: ({ accountId, index, step }) => solana.prepareSolanaKey(String(accountId ?? ""), Number(index) || 0, step),
  solanaRememberKey: ({ accountId, index, step }) => solana.rememberSolanaKey(String(accountId ?? ""), Number(index) || 0, step),
  solanaSharedVaults: ({ accountId, index }) => solana.sharedVaultList(String(accountId ?? ""), Number(index) || 0),
  solanaSharedState: ({ accountId, index, vault }) => solana.sharedVaultState(String(accountId ?? ""), Number(index) || 0, vault ? String(vault) : undefined),
  solanaForgetShared: ({ accountId, vault }) => solana.forgetSharedVault(String(accountId ?? ""), String(vault ?? "")),
  solanaPrepareShared: ({ accountId, index, step }) => solana.prepareSharedMultisig(String(accountId ?? ""), Number(index) || 0, step),
  solanaEnableShared: ({ accountId, index, threshold, invites }) => solana.prepareEnableSharedVault(String(accountId ?? ""), Number(index) || 0, Number(threshold), Array.isArray(invites) ? invites : []),
  suggestedChain: async () => {
    const chain = await solana.suggestedChain();
    return chain ? { chain } : null;
  },
  jupiterQuote: ({ inputMint, outputMint, amount, slippageBps }) => solana.jupiterQuote(String(inputMint ?? ""), String(outputMint ?? ""), String(amount ?? ""), true, Number(slippageBps) || 50),
  holderStatus: () => solana.holderStatus(),
  solanaInspect: ({ address, mint }) => solana.inspectSolanaAddress(String(address ?? ""), String(mint ?? "")),
  solanaResolve: ({ name }) => solana.resolveSolDomain(String(name ?? "")),
  solanaPrices: ({ mints }) => solana.solanaPrices(Array.isArray(mints) ? mints.map(String) : []),
  solanaActivity: ({ accountId }) => solana.listSolanaActivity(String(accountId ?? "")),
  solanaRecents: ({ accountId }) => solana.listSolanaRecents(String(accountId ?? "")),
  solanaStatus: ({ signature }) => solana.signatureStatus(String(signature ?? "")),
  edgenetOverview: ({ index }) => edgenet.edgenetOverview(Number(index) || 0),
  edgenetAirdrop: ({ index }) => edgenet.edgenetAirdrop(Number(index) || 0),
  edgenetHistory: ({ index }) => edgenet.edgenetHistory(Number(index) || 0),
  edgenetPrepare: ({ index, to, sol }) => edgenet.edgenetPrepare(Number(index) || 0, String(to ?? ""), String(sol ?? "")),
  edgenetSend: ({ holdId }) => edgenet.edgenetSend(String(holdId ?? "")),
  edgenetMigratePrepare: ({ index }) => edgenet.edgenetMigratePrepare(Number(index) || 0),
  edgenetMigrateSend: ({ holdId }) => edgenet.edgenetMigrateSend(String(holdId ?? "")),
  edgenetDrop: ({ holdId }) => { edgenet.edgenetDrop(String(holdId ?? "")); return true; },
  vectorOverview: ({ index }) => vector.vectorOverview(Number(index) || 0),
  vectorAirdrop: ({ index }) => vector.vectorAirdrop(Number(index) || 0),
  vectorFund: ({ index, sol }) => vector.vectorFund(Number(index) || 0, String(sol ?? "")),
  vectorInitialize: ({ index }) => vector.vectorInitialize(Number(index) || 0),
  vectorTransfer: ({ index, to, sol }) => vector.vectorTransfer(Number(index) || 0, String(to ?? ""), String(sol ?? "")),
  vectorMigrate: ({ index }) => vector.vectorMigrate(Number(index) || 0),
  vectorMigratePrepare: ({ index }) => vector.vectorMigratePrepare(Number(index) || 0),
  vectorMigrateSend: ({ holdId }) => vector.vectorMigrateSend(String(holdId ?? "")),
  vectorMigrateDrop: ({ holdId }) => { vector.vectorMigrateDrop(String(holdId ?? "")); return true; },
  solanaHistory: async ({ accountId, index }) => {
    if (await imported.importedAccount(String(accountId ?? ""))) return imported.importedHistory(String(accountId ?? ""));
    return solana.vaultHistory(String(accountId ?? ""), Number(index) || 0);
  },
  activityFeed: ({ accountId, index, filter }) => activity.activityFeed(String(accountId ?? ""), Number(index) || 0, filter === "solana" || filter === "starknet" || filter === "xlayer" ? filter : "all"),
  solanaCloseToken: ({ accountId, index, mint }) => solana.prepareCloseToken(Number(index) || 0, String(accountId ?? ""), String(mint ?? "")),
  solanaMarket: ({ mints }) => solana.solanaMarket(Array.isArray(mints) ? mints.map(String) : []),
  solanaChart: ({ mint }) => solana.tokenChart(String(mint ?? "")),
  solanaAddMint: ({ accountId, mint }) => solana.addCustomMint(String(accountId ?? ""), String(mint ?? "")),
  solanaTokenSearch: ({ query }) => solana.searchSolanaTokens(String(query ?? "")),
  solanaImportPreview: ({ accountId, index, mnemonic, privateKey }) => solana.previewImport(String(accountId ?? ""), Number(index) || 0, String(mnemonic ?? ""), String(privateKey ?? "")),
  solanaImportRun: ({ accountId, index }) => solana.runImport(String(accountId ?? ""), Number(index) || 0),
  solanaImportCancel: () => { solana.wipeImportedKey(); return true; },
  solanaProtectReview: ({ accountId, index }) => solana.reviewProtect(String(accountId ?? ""), Number(index) || 0),
  solanaProtectStep: ({ accountId, index }) => solana.stepProtect(String(accountId ?? ""), Number(index) || 0),
  solanaProtectDefer: ({ accountId, index, from, vault }) => solana.deferProtect(String(accountId ?? ""), Number(index) || 0, String(from ?? ""), String(vault ?? "")),
  solanaProtectReminder: ({ accountId }) => solana.protectReminder(String(accountId ?? "")),
  solanaProtectDismiss: ({ accountId }) => solana.dismissProtect(String(accountId ?? "")),
  solanaPrepareDapp: async ({ accountId, index, transactions }) => {
    if (await imported.importedAccount(String(accountId ?? ""))) return imported.prepareImportedDapp(String(accountId ?? ""), Array.isArray(transactions) ? transactions.map(String) : []);
    return solana.prepareDappTransactions(String(accountId ?? ""), Number(index) || 0, Array.isArray(transactions) ? transactions.map(String) : []);
  },
  solanaTxPreview: async ({ id }) => {
    const req = dapp.getApproval(String(id ?? ""));
    if (!req || req.kind !== "solanaTx") throw new Error("no such request");
    if (req.holdId && imported.isImportedHold(req.holdId)) return imported.previewImportedHold(req.holdId, req.vault || "");
    return solana.previewSolanaSign(req.holdId || "", req.vault || "", req.transactions ?? []);
  },
  solanaSignHeld: ({ holdId }) => solana.signHeld(String(holdId ?? "")),

  // approval window
  getApproval: ({ id }) => dapp.getApproval(id),
  // The approval page calls this every 20 s while open: keeps the service worker (and the request
  // waiting in it) alive while the user reads. It does not extend auto-lock.
  ping: () => true,
  approvalQuote: async ({ id }) => {
    const req = dapp.getApproval(id);
    if (!req || req.kind !== "invoke") throw new Error("no such request");
    // Checked again here, before anything is signed (dapp.ts already refused it at request time).
    assertDappCallsAllowed(req.calls as any, (await wallet.getAccount(req.accountId)).address);
    const q = await wallet.prepareInvoke(req.accountId, req.calls as any);
    approvalQuotes.set(id, q.prepId);
    return q;
  },
  approvalConfirm: async ({ id, prepId, accountId, ecdsaOnly }) => {
    const req = dapp.getApproval(id);
    if (!req) throw new Error("no such request");
    if (req.kind === "connect" || req.kind === "solanaConnect") await dapp.confirmConnect(id, accountId);
    else if (req.kind === "xlayerConnect") await dapp.confirmConnect(id, accountId);
    else if (req.kind === "xlayerMessage") {
      const sig = await xlayer.signDappMessage((await wallet.getAccount(req.accountId)).keyIndex, req.message);
      dapp.settleApproval(id, true, sig);
    }
    else if (req.kind === "xlayerTx") {
      const hash = await xlayer.sendHeld(req.holdId);
      dapp.settleApproval(id, true, hash);
    }
    else if (req.kind === "solanaMessage") {
      const raw = Uint8Array.from(atob(req.message), (c) => c.charCodeAt(0));
      const sig = (await imported.importedAccount(req.accountId))
        ? await imported.signImportedMessage(req.accountId, raw)
        : await solana.signSolanaMessage(req.keyIndex, raw, req.accountId);
      let text = "";
      for (const b of sig) text += String.fromCharCode(b);
      dapp.settleApproval(id, true, btoa(text));
    }
    else if (req.kind === "solanaTx") {
      const running = solanaSigning.get(id);
      if (running) return running;
      const job = (async () => {
        try {
          if (!req.holdId) throw new Error(req.note || "This transaction cannot be signed.");
          if (imported.isImportedHold(req.holdId)) {
            const signed = await imported.signImportedHold(req.holdId, req.send !== false);
            dapp.settleApproval(id, true, req.send === false ? { transactions: [signed.transaction], signatures: [signed.signature] } : { transactions: [""], signatures: [signed.signature] });
          } else if (req.send === false) {
            const signed = await solana.signHeldChain(req.holdId);
            dapp.settleApproval(id, true, signed);
          } else {
            const signatures = await solana.sendHeldAll(req.holdId);
            dapp.settleApproval(id, true, { transactions: signatures.map(() => ""), signatures });
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          // The page is still waiting on this approval. A throw that only the
          // popup sees leaves jup.ag on Pending Wallet Signature.
          dapp.settleApproval(id, false, undefined, false, message);
          throw error;
        }
      })();
      solanaSigning.set(id, job);
      try { return await job; }
      finally { solanaSigning.delete(id); }
    }
    else if (req.kind === "invoke") {
      // Only the quote made for this request (same account, same calls) can be sent for it.
      if (!prepId || approvalQuotes.get(id) !== prepId) throw new Error("this quote does not belong to this request: review it again");
      approvalQuotes.delete(id);
      // Noted before submitting (see send above). On an error the request stays open: the
      // approval window asks for a new quote (approvalQuote) and the user reviews again.
      let noted: string | null = null;
      const label = `Approved on ${hostOf(req.origin)}`;
      try {
        const hash = await wallet.sendPrepared(prepId, async (h) => { noted = h; await store.addTxNote({ hash: h, accountId: req.accountId, label, at: Date.now(), kind: "call" }).catch(() => {}); }, { ecdsaOnly: ecdsaOnly === true });
        dapp.settleApproval(id, true, hash);
      } catch (e) {
        if (noted) await store.removeTxNote(noted).catch(() => {});
        throw e;
      }
    }
    else dapp.settleApproval(id, true, await wallet.signTypedData(req.accountId, req.typedData as TypedData, { ecdsaOnly: ecdsaOnly === true }));
  },
  approvalReject: ({ id, prepId }) => { if (prepId) wallet.dropPrepared(prepId); approvalQuotes.delete(id); dapp.settleApproval(id, false); },
};

/** Background reads a screen makes on its own (live quotes, token search): they do not count as activity for auto-lock. */
const NO_TOUCH = new Set(["quoteSwap", "findTokens"]);
const LOCKED_OK = new Set(["ping", "state", "generateWords", "initVault", "unlock", "lock", "reset", "getApproval", "approvalReject", "migrationProgress", "clearMigrationProgress", "usdPrices", "balancesOf", "importPreviewKey", "importPreviewWords", "importSave"]);

/** One broadcast per approval. A second click on Sign waits for that broadcast. */
const solanaSigning = new Map<string, Promise<void>>();

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  // Only our own pages may call the UI RPC. Content scripts use the "dapp" port below.
  if (sender.id !== chrome.runtime.id || !sender.url?.startsWith(EXT_ORIGIN) || msg?.kind !== "ui") return false;
  const fn = ui[msg.method];
  (async () => {
    if (!fn) throw new Error(`unknown method ${msg.method}`);
    if (!LOCKED_OK.has(msg.method)) {
      if (!(await wallet.isUnlocked())) throw new Error("locked");
      if (!NO_TOUCH.has(msg.method)) await wallet.touchAutoLock();
    }
    return fn(msg.params ?? {});
  })()
    .then((result) => sendResponse({ ok: true, result: jsonSafe(result) }))
    .catch((e) => sendResponse({ ok: false, error: e instanceof WrongPasswordError ? "wrong password" : (e?.message ?? String(e)) }));
  return true;
});

const jsonSafe = (v: unknown) => JSON.parse(JSON.stringify(v ?? null, (_, x) => (typeof x === "bigint" ? x.toString() : x instanceof Uint8Array ? undefined : x)));

// ---------------------------------------------------------------- dapp ports (content scripts)

const ports = new Map<chrome.runtime.Port, string>();

dapp.setEmitter((origin, event, data) => {
  for (const [port, o] of ports) if (o === origin) port.postMessage({ event, data });
});

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "dapp" || port.sender?.id !== chrome.runtime.id || !port.sender.origin) return port.disconnect();
  const origin = port.sender.origin;
  // Only http(s) pages; https required except for localhost development.
  const u = new URL(origin);
  if (!(u.protocol === "https:" || (u.protocol === "http:" && ["localhost", "127.0.0.1"].includes(u.hostname)))) return port.disconnect();
  ports.set(port, origin);
  port.onDisconnect.addListener(() => ports.delete(port));
  port.onMessage.addListener(async (msg) => {
    const { id, type, params } = msg ?? {};
    try {
      const result = await dapp.handleRequest(origin, String(type), params);
      port.postMessage({ id, result: jsonSafe(result) });
    } catch (e: any) {
      const code = e instanceof dapp.WalletApiError ? e.code : dapp.ERR.UNKNOWN_ERROR;
      port.postMessage({ id, error: { code, message: e?.message ?? String(e) } });
    }
  });
});
