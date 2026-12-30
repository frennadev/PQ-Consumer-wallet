// X Layer transaction signing. secp256k1 over keccak, EIP-1559 when the node reports a base fee.
import { secp256k1 } from "@noble/curves/secp256k1";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils";
import { bytesOf, checksumAddress, hexOf, intBytes, keccak, rlpEncode } from "./xlayer-codec.js";
import { XLAYER_CHAIN_ID } from "./xlayer-net.js";

export interface UnsignedTx {
  chainId?: number;
  nonce: bigint;
  to: string;
  value: bigint;
  data: string;
  gasLimit: bigint;
  /** Present for EIP-1559. */
  maxFeePerGas?: bigint;
  maxPriorityFeePerGas?: bigint;
  /** Present for a legacy transaction. */
  gasPrice?: bigint;
}

export function addressFromPrivateKey(privateKeyHex: string): string {
  const priv = hexToBytes(privateKeyHex.replace(/^0x/, ""));
  try {
    const pub = secp256k1.getPublicKey(priv, false);
    const hash = keccak(pub.slice(1));
    return checksumAddress("0x" + bytesToHex(hash.slice(12)));
  } finally {
    priv.fill(0);
  }
}

function signHash(hash: Uint8Array, privateKeyHex: string): { yParity: number; r: bigint; s: bigint } {
  const priv = hexToBytes(privateKeyHex.replace(/^0x/, ""));
  try {
    const sig = secp256k1.sign(hash, priv, { prehash: false, lowS: true });
    return { yParity: sig.recovery, r: sig.r, s: sig.s };
  } finally {
    priv.fill(0);
  }
}

export function encodeUnsigned(tx: UnsignedTx): Uint8Array {
  const chainId = tx.chainId ?? XLAYER_CHAIN_ID;
  const to = tx.to ? bytesOf(tx.to) : new Uint8Array();
  const data = tx.data && tx.data !== "0x" ? bytesOf(tx.data) : new Uint8Array();
  if (tx.maxFeePerGas != null && tx.maxPriorityFeePerGas != null) {
    return Uint8Array.of(0x02, ...rlpEncode([
      intBytes(BigInt(chainId)),
      intBytes(tx.nonce),
      intBytes(tx.maxPriorityFeePerGas),
      intBytes(tx.maxFeePerGas),
      intBytes(tx.gasLimit),
      to,
      intBytes(tx.value),
      data,
      [],
    ]));
  }
  if (tx.gasPrice == null) throw new Error("missing gas price");
  return rlpEncode([
    intBytes(tx.nonce),
    intBytes(tx.gasPrice),
    intBytes(tx.gasLimit),
    to,
    intBytes(tx.value),
    data,
    intBytes(BigInt(chainId)),
    new Uint8Array(),
    new Uint8Array(),
  ]);
}

export function signTransaction(tx: UnsignedTx, privateKeyHex: string): { raw: string; hash: string; from: string } {
  const chainId = tx.chainId ?? XLAYER_CHAIN_ID;
  const unsigned = encodeUnsigned(tx);
  const hash = keccak(unsigned);
  const sig = signHash(hash, privateKeyHex);
  const to = tx.to ? bytesOf(tx.to) : new Uint8Array();
  const data = tx.data && tx.data !== "0x" ? bytesOf(tx.data) : new Uint8Array();
  let raw: Uint8Array;
  if (tx.maxFeePerGas != null && tx.maxPriorityFeePerGas != null) {
    raw = Uint8Array.of(0x02, ...rlpEncode([
      intBytes(BigInt(chainId)),
      intBytes(tx.nonce),
      intBytes(tx.maxPriorityFeePerGas),
      intBytes(tx.maxFeePerGas),
      intBytes(tx.gasLimit),
      to,
      intBytes(tx.value),
      data,
      [],
      intBytes(BigInt(sig.yParity)),
      intBytes(sig.r),
      intBytes(sig.s),
    ]));
  } else {
    if (tx.gasPrice == null) throw new Error("missing gas price");
    const v = BigInt(chainId) * 2n + 35n + BigInt(sig.yParity);
    raw = rlpEncode([
      intBytes(tx.nonce),
      intBytes(tx.gasPrice),
      intBytes(tx.gasLimit),
      to,
      intBytes(tx.value),
      data,
      intBytes(v),
      intBytes(sig.r),
      intBytes(sig.s),
    ]);
  }
  return { raw: hexOf(raw), hash: hexOf(keccak(raw)), from: addressFromPrivateKey(privateKeyHex) };
}

export function personalSign(message: string, privateKeyHex: string): string {
  const body = message.startsWith("0x") ? bytesOf(message) : new TextEncoder().encode(message);
  const prefix = new TextEncoder().encode(`\x19Ethereum Signed Message:\n${body.length}`);
  const packed = new Uint8Array(prefix.length + body.length);
  packed.set(prefix);
  packed.set(body, prefix.length);
  const sig = signHash(keccak(packed), privateKeyHex);
  const out = new Uint8Array(65);
  out.set(hexToBytes(sig.r.toString(16).padStart(64, "0")), 0);
  out.set(hexToBytes(sig.s.toString(16).padStart(64, "0")), 32);
  out[64] = 27 + sig.yParity;
  return hexOf(out);
}
