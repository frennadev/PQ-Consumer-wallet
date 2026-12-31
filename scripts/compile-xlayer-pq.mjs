#!/usr/bin/env node
// Compile the X Layer post-quantum account, factory, and testnet swap venue.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import solc from "solc";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const sources = {
  "AetherPqAccount.sol": { content: readFileSync(resolve(root, "contracts/xlayer/AetherPqAccount.sol"), "utf8") },
  "AetherPqFactory.sol": { content: readFileSync(resolve(root, "contracts/xlayer/AetherPqFactory.sol"), "utf8") },
  "AetherTestSwap.sol": { content: readFileSync(resolve(root, "contracts/xlayer/AetherTestSwap.sol"), "utf8") },
};

const input = {
  language: "Solidity",
  sources,
  settings: {
    optimizer: { enabled: true, runs: 200 },
    outputSelection: { "*": { "*": ["abi", "evm.bytecode.object", "evm.deployedBytecode.object"] } },
  },
};

const output = JSON.parse(solc.compile(JSON.stringify(input)));
const errors = (output.errors ?? []).filter((e) => e.severity === "error");
if (errors.length) {
  for (const err of errors) console.error(err.formattedMessage);
  process.exit(1);
}
for (const warn of output.errors ?? []) console.error(warn.formattedMessage);

function artifact(file, name) {
  const c = output.contracts[file][name];
  return { contractName: name, abi: c.abi, bytecode: "0x" + c.evm.bytecode.object, deployedBytecode: "0x" + c.evm.deployedBytecode.object };
}

const artifacts = {
  AetherPqAccount: artifact("AetherPqAccount.sol", "AetherPqAccount"),
  AetherPqFactory: artifact("AetherPqFactory.sol", "AetherPqFactory"),
  AetherTestToken: artifact("AetherTestSwap.sol", "AetherTestToken"),
  AetherTestSwap: artifact("AetherTestSwap.sol", "AetherTestSwap"),
};

mkdirSync(resolve(root, "release"), { recursive: true });
writeFileSync(resolve(root, "release/xlayer-pq-artifacts.json"), JSON.stringify(artifacts, null, 2) + "\n");
writeFileSync(resolve(root, "packages/extension/src/shared/xlayer-pq-artifacts.json"), JSON.stringify({
  AetherPqAccount: { abi: artifacts.AetherPqAccount.abi, bytecode: artifacts.AetherPqAccount.bytecode },
  AetherPqFactory: { abi: artifacts.AetherPqFactory.abi, bytecode: artifacts.AetherPqFactory.bytecode },
}, null, 2) + "\n");
console.log("compiled", Object.keys(artifacts).join(", "));
