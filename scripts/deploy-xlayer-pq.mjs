#!/usr/bin/env node
// Deploy the post-quantum factory. Testnet sends transactions. Mainnet is a dry run only.
//
//   PQ_XLAYER_DEPLOY_KEY=0x... node scripts/deploy-xlayer-pq.mjs --network testnet --send
//   node scripts/deploy-xlayer-pq.mjs --network mainnet
//
// Never pass a mainnet key. This script refuses --send on mainnet.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { keccak_256 } from "@noble/hashes/sha3";
import { secp256k1 } from "../node_modules/@noble/curves/secp256k1.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const artifacts = JSON.parse(readFileSync(resolve(root, "release/xlayer-pq-artifacts.json"), "utf8"));

const args = process.argv.slice(2);
const network = args.includes("--network") ? args[args.indexOf("--network") + 1] : "testnet";
const send = args.includes("--send");
if (network !== "testnet" && network !== "mainnet") throw new Error("network must be testnet or mainnet");
if (network === "mainnet" && send) throw new Error("Refusing to deploy to mainnet. Run without --send for the dry run.");

const NET = network === "testnet"
  ? { chainId: 1952, rpc: "https://testrpc.xlayer.tech/terigon", explorer: "https://web3.okx.com/explorer/xlayer-test/tx/" }
  : { chainId: 196, rpc: "https://rpc.xlayer.tech", explorer: "https://web3.okx.com/explorer/xlayer/tx/" };

async function rpc(method, params = []) {
  const res = await fetch(NET.rpc, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const body = await res.json();
  if (body.error) throw new Error(body.error.message || "RPC error");
  return body.result;
}

function rlpLen(len, offset) {
  if (len < 56) return Uint8Array.of(offset + len);
  const hex = len.toString(16);
  const body = hexToBytes(hex.length % 2 ? "0" + hex : hex);
  return Uint8Array.of(offset + 55 + body.length, ...body);
}
function concat(parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
function rlp(input) {
  if (input instanceof Uint8Array) {
    if (input.length === 1 && input[0] < 0x80) return input;
    return concat([rlpLen(input.length, 0x80), input]);
  }
  const body = concat(input.map(rlp));
  return concat([rlpLen(body.length, 0xc0), body]);
}
function intBytes(value) {
  if (value === 0n) return new Uint8Array();
  let hex = value.toString(16);
  if (hex.length % 2) hex = "0" + hex;
  return hexToBytes(hex);
}

function addressOf(privHex) {
  const pub = secp256k1.getPublicKey(hexToBytes(privHex.replace(/^0x/, "")), false);
  return "0x" + bytesToHex(keccak_256(pub.slice(1)).slice(12));
}

function signTx(privHex, nonce, to, data, gasLimit, fees, value = 0n) {
  const toBytes = to ? hexToBytes(to.replace(/^0x/, "")) : new Uint8Array();
  const dataBytes = data && data !== "0x" ? hexToBytes(data.replace(/^0x/, "")) : new Uint8Array();
  const unsigned = Uint8Array.of(0x02, ...rlp([
    intBytes(BigInt(NET.chainId)),
    intBytes(nonce),
    intBytes(fees.priority),
    intBytes(fees.maxFee),
    intBytes(gasLimit),
    toBytes,
    intBytes(value),
    dataBytes,
    [],
  ]));
  const hash = keccak_256(unsigned);
  const sig = secp256k1.sign(hash, hexToBytes(privHex.replace(/^0x/, "")), { prehash: false, format: "recovered" });
  const recovery = BigInt(sig[0] & 1);
  const r = BigInt("0x" + bytesToHex(sig.slice(1, 33)));
  const s = BigInt("0x" + bytesToHex(sig.slice(33, 65)));
  const raw = Uint8Array.of(0x02, ...rlp([
    intBytes(BigInt(NET.chainId)),
    intBytes(nonce),
    intBytes(fees.priority),
    intBytes(fees.maxFee),
    intBytes(gasLimit),
    toBytes,
    intBytes(value),
    dataBytes,
    [],
    intBytes(recovery),
    intBytes(r),
    intBytes(s),
  ]));
  return "0x" + bytesToHex(raw);
}

async function fees() {
  const block = await rpc("eth_getBlockByNumber", ["latest", false]);
  const base = BigInt(block.baseFeePerGas || "0x0");
  let priority = 1n;
  try { priority = BigInt(await rpc("eth_maxPriorityFeePerGas")); } catch { /* keep */ }
  return { priority, maxFee: base * 2n + priority };
}

async function wait(hash) {
  for (let i = 0; i < 40; i++) {
    const receipt = await rpc("eth_getTransactionReceipt", [hash]);
    if (receipt) {
      if (receipt.status !== "0x1" && receipt.status !== "0x01") throw new Error("deploy failed " + hash);
      return receipt;
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
  throw new Error("no receipt for " + hash);
}

const factoryGas = 1_800_000n;
const accountNote = "A user upgrade also deploys one account, about 1.2M gas, then moves funds.";
console.log(JSON.stringify({
  network,
  chainId: NET.chainId,
  send,
  factoryBytecodeBytes: (artifacts.AetherPqFactory.bytecode.length - 2) / 2,
  estimatedFactoryGas: factoryGas.toString(),
  note: network === "mainnet"
    ? "Mainnet deploy is not sent. Fund a deployer with about 0.01 OKB, then run the same script on a machine you control. Do not paste the key into chat."
    : accountNote,
}, null, 2));

if (!send) process.exit(0);

const key = (process.env.PQ_XLAYER_DEPLOY_KEY || "").trim();
if (!/^0x[0-9a-fA-F]{64}$/.test(key)) throw new Error("Set PQ_XLAYER_DEPLOY_KEY to the testnet deployer key.");
const from = addressOf(key);
const balance = BigInt(await rpc("eth_getBalance", [from, "latest"]));
console.log("deployer", from, "balance", balance.toString());
if (balance === 0n) throw new Error("Deployer has no testnet OKB.");

async function deploy(name, bytecode, extra = "0x") {
  const data = bytecode + extra.replace(/^0x/, "");
  const nonce = BigInt(await rpc("eth_getTransactionCount", [from, "pending"]));
  const f = await fees();
  let gas = 2_500_000n;
  try { gas = BigInt(await rpc("eth_estimateGas", [{ from, data }])) * 12n / 10n; } catch { /* keep */ }
  const raw = signTx(key, nonce, "", data, gas, f);
  const hash = await rpc("eth_sendRawTransaction", [raw]);
  const receipt = await wait(hash);
  console.log(name, receipt.contractAddress, hash, "gas", BigInt(receipt.gasUsed).toString());
  return { address: receipt.contractAddress, hash, gasUsed: BigInt(receipt.gasUsed).toString() };
}

const factory = await deploy("factory", artifacts.AetherPqFactory.bytecode);
const out = { network, chainId: NET.chainId, factory, deployedAt: new Date().toISOString() };

if (network === "testnet") {
  const token = await deploy("token", artifacts.AetherTestToken.bytecode);
  // constructor(address,uint256) rate = 1_000_000 tUSD units per OKB? rate is 6-decimal units per 1e18 wei.
  // 1 OKB -> 100 tUSD = 100_000_000
  const rate = (100_000_000n).toString(16).padStart(64, "0");
  const tokenArg = token.address.replace(/^0x/, "").padStart(64, "0");
  const swap = await deploy("swap", artifacts.AetherTestSwap.bytecode, tokenArg + rate);
  const mintSel = bytesToHex(keccak_256(new TextEncoder().encode("mint(address,uint256)")).slice(0, 4));
  const mintData = "0x" + mintSel + swap.address.replace(/^0x/, "").padStart(64, "0") + (10n ** 15n).toString(16).padStart(64, "0");
  const nonce = BigInt(await rpc("eth_getTransactionCount", [from, "pending"]));
  const f = await fees();
  const mintHash = await rpc("eth_sendRawTransaction", [signTx(key, nonce, token.address, mintData, 120_000n, f)]);
  const mintReceipt = await wait(mintHash);
  console.log("mint", mintHash, "gas", BigInt(mintReceipt.gasUsed).toString());
  out.token = token;
  out.swap = swap;
  out.mint = { hash: mintHash, gasUsed: BigInt(mintReceipt.gasUsed).toString() };
}

writeFileSync(resolve(root, `release/xlayer-pq-${network}.json`), JSON.stringify(out, null, 2) + "\n");
console.log("wrote", `release/xlayer-pq-${network}.json`);
