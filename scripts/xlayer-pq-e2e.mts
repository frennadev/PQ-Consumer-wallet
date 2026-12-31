// Testnet end-to-end: create a post-quantum account, move OKB, send, and swap.
// Uses only X Layer testnet. Does not touch mainnet.
import { readFileSync, writeFileSync } from "node:fs";
import { mnemonicToSeed, ethereumPrivateKey } from "../packages/kit/src/keys.ts";
import { addressFromPrivateKey, signTransaction } from "../packages/extension/src/shared/xlayer-tx.ts";
import { xlayerMldsaFromSeed, xlayerMldsaSignDeterministic } from "../packages/extension/src/shared/xlayer-mldsa.ts";
import {
  encodeCreateAccount, encodeExecuteSigned, encodeGetAddress, pqAccountSalt, pqDigest, predictPqAccount,
} from "../packages/extension/src/shared/xlayer-pq.ts";
import { selector, pad32, decodeUint } from "../packages/extension/src/shared/xlayer-codec.ts";

const RPC = "https://testrpc.xlayer.tech/terigon";
const CHAIN = 1952;
const FACTORY = "0xdd6dd75ce8aa447ee2af8ca5d6f60cbd6a59a5c7";
const SWAP = "0xbd05e69faf7a7351a9839aeceedb4e8dac163c70";
const TOKEN = "0xb71f14661146738e764b853cc2c5a8206fd92244";
const WORDS = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const EXPLORER = "https://web3.okx.com/explorer/xlayer-test/tx/";

async function rpc(method: string, params: unknown[] = []) {
  const res = await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const body = await res.json();
  if (body.error) throw new Error(body.error.message || "RPC error");
  return body.result;
}

async function fees() {
  const block = await rpc("eth_getBlockByNumber", ["latest", false]);
  const base = BigInt(block.baseFeePerGas || "0x0");
  let priority = 1n;
  try { priority = BigInt(await rpc("eth_maxPriorityFeePerGas")); } catch { /* keep */ }
  return { maxFeePerGas: base * 2n + priority, maxPriorityFeePerGas: priority };
}

async function send(priv: string, to: string, value: bigint, data: string) {
  const from = addressFromPrivateKey(priv);
  const nonce = BigInt(await rpc("eth_getTransactionCount", [from, "pending"]));
  const f = await fees();
  let gas = 800_000n;
  try { gas = BigInt(await rpc("eth_estimateGas", [{ from, to, value: "0x" + value.toString(16), data }])) * 13n / 10n; } catch { /* keep */ }
  const signed = signTransaction({ chainId: CHAIN, nonce, to, value, data, gasLimit: gas, ...f }, priv);
  const hash = String(await rpc("eth_sendRawTransaction", [signed.raw]));
  for (let i = 0; i < 40; i++) {
    const receipt = await rpc("eth_getTransactionReceipt", [hash]);
    if (receipt) {
      if (receipt.status !== "0x1" && receipt.status !== "0x01") throw new Error("failed " + hash);
      return { hash, gasUsed: BigInt(receipt.gasUsed), fee: BigInt(receipt.gasUsed) * BigInt(receipt.effectiveGasPrice || "0x0") };
    }
    await new Promise((r) => setTimeout(r, 1200));
  }
  throw new Error("no receipt " + hash);
}

const deployer = readFileSync("/tmp/xlayer-testnet-deployer.key", "utf8").trim();
const seed = mnemonicToSeed(WORDS);
const userKey = ethereumPrivateKey(seed, 0);
const user = addressFromPrivateKey(userKey);
const pq = xlayerMldsaFromSeed(seed, 0);
const salt = pqAccountSalt(user, 0);
const predicted = predictPqAccount(FACTORY, pq.publicKey, user, 0);
const onchain = String(await rpc("eth_call", [{ to: FACTORY, data: encodeGetAddress(pq.publicKey, salt) }, "latest"]));
const factoryAddr = "0x" + onchain.slice(-40);
if (factoryAddr.toLowerCase() !== predicted.toLowerCase()) throw new Error(`CREATE2 mismatch ${predicted} ${factoryAddr}`);

const userBal = BigInt(await rpc("eth_getBalance", [user, "latest"]));
const fund = userBal < 3n * 10n ** 16n ? await send(deployer, user, 4n * 10n ** 16n, "0x") : null;

const code = String(await rpc("eth_getCode", [predicted, "latest"]));
const created = code.length <= 2 ? await send(userKey, FACTORY, 0n, encodeCreateAccount(pq.publicKey, salt)) : null;

const accountBal = BigInt(await rpc("eth_getBalance", [predicted, "latest"]));
const move = accountBal < 10n ** 16n ? await send(userKey, predicted, 2n * 10n ** 16n, "0x") : null;

const recipient = "0x2222222222222222222222222222222222222222";
const sendCalls = [{ target: recipient, value: 10n ** 15n, data: "0x" }];
const nonce0 = decodeUint(String(await rpc("eth_call", [{ to: predicted, data: selector("nonce()") }, "latest"])));
const digest = pqDigest(CHAIN, predicted, nonce0, sendCalls);
// digestOf(Call[],uint256) — compare local encoding with the contract.

const sig = xlayerMldsaSignDeterministic(digest, pq.secretKey);
const sent = await send(userKey, predicted, 0n, encodeExecuteSigned(sendCalls, nonce0, sig));
for (let i = 0; i < 20; i++) {
  const n = decodeUint(String(await rpc("eth_call", [{ to: predicted, data: selector("nonce()") }, "latest"])));
  if (n === nonce0 + 1n) break;
  await new Promise((r) => setTimeout(r, 1000));
}

const swapAmount = 5n * 10n ** 15n;
const minOut = 1n;
const swapData = selector("swapOkbForToken(uint256)") + pad32(minOut);
const swapCalls = [{ target: SWAP, value: swapAmount, data: swapData }];
const nonce1 = decodeUint(String(await rpc("eth_call", [{ to: predicted, data: selector("nonce()") }, "latest"])));
const swapDigest = pqDigest(CHAIN, predicted, nonce1, swapCalls);
const swapSig = xlayerMldsaSignDeterministic(swapDigest, pq.secretKey);
const swapped = await send(userKey, predicted, 0n, encodeExecuteSigned(swapCalls, nonce1, swapSig));

const tokenBal = decodeUint(String(await rpc("eth_call", [{ to: TOKEN, data: selector("balanceOf(address)") + predicted.slice(2).padStart(64, "0") }, "latest"])));
const pqBal = BigInt(await rpc("eth_getBalance", [predicted, "latest"]));

const report = {
  user,
  account: predicted,
  fund,
  created,
  move,
  send: sent,
  swap: swapped,
  tokenBalance: tokenBal.toString(),
  accountOkb: pqBal.toString(),
  links: {
    factory: EXPLORER + "0xd82627cbf693985b95cfc2499a46c25eb25b29dd49f0fa9113f3baccbef00098",
    create: created ? EXPLORER + created.hash : null,
    move: move ? EXPLORER + move.hash : null,
    send: EXPLORER + sent.hash,
    swap: EXPLORER + swapped.hash,
  },
};
pq.secretKey.fill(0);
writeFileSync("/tmp/xlayer-pq-e2e.json", JSON.stringify(report, (_, v) => typeof v === "bigint" ? v.toString() : v, 2));
console.log(JSON.stringify(report, (_, v) => typeof v === "bigint" ? v.toString() : v, 2));
