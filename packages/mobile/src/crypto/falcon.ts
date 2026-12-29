/**
 * Falcon-512 through the same PQClean WASM the extension uses. If Hermes cannot
 * load WebAssembly, fall back to noble's keygen/sign, which the kit already
 * proves matches the frozen profile on every published vector.
 */
import { falcon512 } from "@noble/post-quantum/falcon.js";
import { falconKeygen as wasmKeygen, falconSign as wasmSign, falconVerify as wasmVerify } from "../../../kit/src/falcon_ref";

let wasmOk: boolean | null = null;

function wasmAvailable(): boolean {
  if (wasmOk != null) return wasmOk;
  try {
    wasmOk = typeof WebAssembly !== "undefined" && typeof WebAssembly.Instance === "function";
  } catch {
    wasmOk = false;
  }
  return wasmOk;
}

export function falconKeygen(seed: Uint8Array): { publicKey: Uint8Array; secretKey: Uint8Array } {
  if (wasmAvailable()) {
    try {
      return wasmKeygen(seed);
    } catch {
      wasmOk = false;
    }
  }
  const pair = falcon512.keygen(seed);
  return { publicKey: pair.publicKey, secretKey: pair.secretKey };
}

export function falconSign(message: Uint8Array, secretKey: Uint8Array): Uint8Array {
  if (wasmAvailable()) {
    try {
      return wasmSign(message, secretKey);
    } catch {
      wasmOk = false;
    }
  }
  return falcon512.sign(message, secretKey);
}

export function falconVerify(signature: Uint8Array, message: Uint8Array, publicKey: Uint8Array): boolean {
  if (wasmAvailable()) {
    try {
      return wasmVerify(signature, message, publicKey);
    } catch {
      wasmOk = false;
    }
  }
  return falcon512.verify(signature, message, publicKey);
}
