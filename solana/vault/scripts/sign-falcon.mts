// Signs Falcon-512 messages for the vault tests with the same WASM signer the
// extension uses. The seed below is a public test vector, not a wallet.
// The secret key stays in this process and is never written or printed.
import { readFileSync } from "node:fs";
import { falconKeygen, falconSign } from "../../../packages/kit/src/falcon_ref.ts";

const FALCON_SOLANA_SIG_LEN = 666;

function seedFor(index: number): Uint8Array {
  const seed = new Uint8Array(48);
  for (let i = 0; i < 48; i++) seed[i] = (i * 17 + index + 9) & 0xff;
  return seed;
}

function pad(sig: Uint8Array): Uint8Array {
  if (sig.length === 0 || sig[0] !== 0x39) throw new Error("expected a compressed Falcon-512 signature");
  if (sig.length > FALCON_SOLANA_SIG_LEN) throw new Error("Falcon signature is longer than 666 bytes");
  const out = new Uint8Array(FALCON_SOLANA_SIG_LEN);
  out.set(sig);
  return out;
}

function hex(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("hex");
}

const lines = readFileSync(process.argv[2], "utf8").split("\n").map((l) => l.trim()).filter(Boolean);
const wanted = new Set<number>();
const messages: { id: string; key: number; message: string }[] = [];
for (const line of lines) {
  const parts = line.split(" ");
  if (parts[0] === "KEY") wanted.add(Number(parts[1]));
  else if (parts[0] === "MSG") messages.push({ id: parts[1], key: Number(parts[2]), message: parts[3] });
  else throw new Error(`bad request line`);
}

const secrets = new Map<number, Uint8Array>();
const out: string[] = [];
for (const index of [...wanted].sort((a, b) => a - b)) {
  const pair = falconKeygen(seedFor(index));
  if (pair.publicKey.length !== 897 || pair.publicKey[0] !== 0x09) throw new Error("unexpected Falcon public key");
  secrets.set(index, pair.secretKey);
  out.push(`PUB ${index} ${hex(pair.publicKey)}`);
}
for (const item of messages) {
  const secret = secrets.get(item.key);
  if (!secret) throw new Error(`no key ${item.key}`);
  const sig = pad(falconSign(Buffer.from(item.message, "hex"), secret));
  out.push(`SIG ${item.id} ${hex(sig)}`);
}
process.stdout.write(out.join("\n") + "\n");
