// Base58 for Solana addresses and classic signatures. TxV2 ids stay hex.

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

export function b58encode(bytes: Uint8Array): string {
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
  const size = Math.ceil(bytes.length * 138 / 100) + 1;
  const b58 = new Uint8Array(size);
  let length = 0;
  for (let i = zeros; i < bytes.length; i++) {
    let carry = bytes[i]!;
    let j = 0;
    for (let k = size - 1; (carry !== 0 || j < length) && k >= 0; k--, j++) {
      carry += 256 * b58[k]!;
      b58[k] = carry % 58;
      carry = Math.floor(carry / 58);
    }
    length = j;
  }
  let it = size - length;
  while (it < size && b58[it] === 0) it++;
  let out = "1".repeat(zeros);
  for (; it < size; it++) out += B58[b58[it]!]!;
  return out;
}

export function b58decode(text: string): Uint8Array {
  const bytes = [0];
  for (const ch of text) {
    const val = B58.indexOf(ch);
    if (val < 0) throw new Error("not a base58 address");
    let carry = val;
    for (let i = 0; i < bytes.length; i++) {
      carry += bytes[i]! * 58;
      bytes[i] = carry & 0xff;
      carry >>= 8;
    }
    while (carry) { bytes.push(carry & 0xff); carry >>= 8; }
  }
  for (let i = 0; text[i] === "1" && i < text.length - 1; i++) bytes.push(0);
  return Uint8Array.from(bytes.reverse());
}
