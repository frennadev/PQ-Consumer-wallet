// Falcon-512 key generation and signing with the PQClean reference implementation
// (crypto_sign/falcon-512/clean), compiled to WebAssembly by wasm/build.sh (threat model K6).
//
// Why: @noble/post-quantum's Falcon is plain JavaScript and has not been reviewed for timing side
// channels; its own notes say JS cannot be constant-time for this. PQClean's clean Falcon does
// all floating point with integer emulation designed to run in constant time, and WebAssembly
// integer instructions do not branch on data. Keys are identical to noble's for the same seed
// (tools/independent-deriver and test/vectors.test.ts check this), so no backup changes.
//
// Hygiene: after every call the module's stack (where keys and intermediate values live) and
// the io buffer are zeroed. The SHAKE contexts it allocates are wiped when freed (wasm/shim).
import { FALCON_WASM_BASE64, FALCON_WASM_STACK_BYTES } from "./falcon_wasm.js";

export const PUBLIC_KEY_BYTES = 897;
export const SECRET_KEY_BYTES = 1281;
const SIG_MAX = 752;
// Layout of the module's 8 KiB io buffer.
const PK = 0, SK = 1024, SIG = 2560, MSG = 3584, MSG_MAX = 8192 - MSG;

interface Exports {
  memory: WebAssembly.Memory;
  __stack_pointer: WebAssembly.Global;
  io(): number;
  // Arguments are offsets into the io buffer.
  keypair(pk: number, sk: number): number;
  sign(sig: number, m: number, mlen: number, sk: number): number;
  verify(sig: number, siglen: number, m: number, mlen: number, pk: number): number;
}

let mod: Exports | null = null;
let pendingSeed: Uint8Array | null = null;

function fromBase64(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function load(): Exports {
  if (mod) return mod;
  let memory: WebAssembly.Memory | null = null;
  const random = (ptr: number, n: number) => {
    const out = new Uint8Array(memory!.buffer, ptr, n);
    if (pendingSeed) {
      // Deterministic keygen: the reference keygen reads exactly its 48-byte seed here.
      if (n !== 48) throw new Error(`Falcon keygen asked for ${n} seed bytes, expected 48`);
      out.set(pendingSeed);
      pendingSeed = null;
    } else {
      crypto.getRandomValues(out); // signing: fresh nonce and sampler seed
    }
  };
  const instance = new WebAssembly.Instance(new WebAssembly.Module(fromBase64(FALCON_WASM_BASE64)), { env: { random } });
  const e = instance.exports as unknown as Exports;
  memory = e.memory;
  mod = e;
  return e;
}

function run<T>(f: (e: Exports, io: Uint8Array) => T): T {
  const e = load();
  const base = e.io();
  const io = new Uint8Array(e.memory.buffer, base, 8192);
  try {
    return f(e, io);
  } finally {
    pendingSeed = null;
    io.fill(0);
    new Uint8Array(e.memory.buffer, 0, FALCON_WASM_STACK_BYTES).fill(0);
  }
}

/** Deterministic key pair from a 48-byte seed (the reference keygen's randombytes input). */
export function falconKeygen(seed: Uint8Array): { publicKey: Uint8Array; secretKey: Uint8Array } {
  if (seed.length !== 48) throw new Error("Falcon seed must be 48 bytes");
  return run((e, io) => {
    pendingSeed = seed;
    if (e.keypair(PK, SK) !== 0) throw new Error("Falcon key generation failed");
    if (pendingSeed !== null) throw new Error("Falcon keygen did not read its seed");
    return { publicKey: io.slice(PK, PK + PUBLIC_KEY_BYTES), secretKey: io.slice(SK, SK + SECRET_KEY_BYTES) };
  });
}

/** Detached signature (header 0x39, 40-byte nonce, compressed s2), randomized as Falcon requires. */
export function falconSign(msg: Uint8Array, secretKey: Uint8Array): Uint8Array {
  if (secretKey.length !== SECRET_KEY_BYTES || secretKey[0] !== 0x59) throw new Error("expected a Falcon-512 secret key");
  if (msg.length > MSG_MAX) throw new Error("message too long");
  return run((e, io) => {
    io.set(secretKey, SK);
    io.set(msg, MSG);
    const len = e.sign(SIG, MSG, msg.length, SK);
    if (!len || len > SIG_MAX) throw new Error("Falcon signing failed");
    return io.slice(SIG, SIG + len);
  });
}

export function falconVerify(sig: Uint8Array, msg: Uint8Array, publicKey: Uint8Array): boolean {
  if (publicKey.length !== PUBLIC_KEY_BYTES || sig.length > SIG_MAX || msg.length > MSG_MAX) return false;
  return run((e, io) => {
    io.set(publicKey, PK);
    io.set(sig, SIG);
    io.set(msg, MSG);
    return e.verify(SIG, sig.length, MSG, msg.length, PK) === 1;
  });
}
