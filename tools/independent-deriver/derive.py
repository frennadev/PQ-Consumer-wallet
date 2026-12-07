#!/usr/bin/env python3
"""Second, independent implementation of key profile starknet-pq-backup-v0.1 (gate 6).

Recomputes every key vector in packages/kit/test/fixtures/vectors-v0.1.json from the words alone,
and checks the published signatures with the Falcon reference verifier. It shares no code with the
TypeScript kit, @noble/*, @scure/* or the upstream signer:

  words -> BIP39 seed           hashlib PBKDF2-HMAC-SHA512 (written here)
  seed  -> ECDSA key            BIP32 over secp256k1, m/44'/9004'/0'/0/i, Starknet grindKey,
                                STARK-curve public key (all written here)
           argentx profile:     BIP32 m/44'/60'/0'/0/0 -> that key as a BIP32 master seed -> as above
  seed  -> Falcon seed          HKDF-SHA512 (written here), salt = profile, info = falcon-512/noble/account/i
  Falcon seed -> Falcon key     PQClean Falcon-512 reference C (`build.sh`), seed as randombytes()
  Falcon key -> 29 felts        14-bit decode, NTT, 29-felt packing (written here)

Only one input is shared with the kit: the NTT root table (packages/kit/src/falcon_ntt_roots.json),
which fixes the evaluation order the on-chain verifier uses. Its algebra is checked below
(every entry a primitive 1024th root of unity mod q, each level the square roots of the one below).

Usage: tools/independent-deriver/build.sh && python3 -I tools/independent-deriver/derive.py
Exit code 0 only if every vector matches.
"""
import hashlib
import hmac
import json
import subprocess
import sys
import unicodedata
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
VECTORS = ROOT / "packages/kit/test/fixtures/vectors-v0.1.json"
ROOTS = ROOT / "packages/kit/src/falcon_ntt_roots.json"
FALCON = HERE / ".build/falcon_ref"
PROFILE = b"starknet-pq-backup-v0.1"

# ---------------------------------------------------------------- BIP39


def bip39_seed(words: str, passphrase: str = "") -> bytes:
    m = unicodedata.normalize("NFKD", " ".join(words.strip().lower().split()))
    salt = unicodedata.normalize("NFKD", "mnemonic" + passphrase)
    return hashlib.pbkdf2_hmac("sha512", m.encode(), salt.encode(), 2048)


# ---------------------------------------------------------------- short Weierstrass arithmetic


def ec_add(P, Q, a, p):
    if P is None:
        return Q
    if Q is None:
        return P
    if P[0] == Q[0]:
        if (P[1] + Q[1]) % p == 0:
            return None
        lam = (3 * P[0] * P[0] + a) * pow(2 * P[1], -1, p) % p
    else:
        lam = (Q[1] - P[1]) * pow(Q[0] - P[0], -1, p) % p
    x = (lam * lam - P[0] - Q[0]) % p
    return (x, (lam * (P[0] - x) - P[1]) % p)


def ec_mul(k, P, a, p):
    R = None
    while k:
        if k & 1:
            R = ec_add(R, P, a, p)
        P = ec_add(P, P, a, p)
        k >>= 1
    return R


# secp256k1 (SEC 2)
K1_P = 2**256 - 2**32 - 977
K1_N = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141
K1_G = (
    0x79BE667EF9DCBBAC55A06295CE870B07029BFCDB2DCE28D959F2815B16F81798,
    0x483ADA7726A3C4655DA4FBFC0E1108A8FD17B448A68554199C47D08FFB10D4B8,
)

# STARK curve (Starknet docs): y^2 = x^3 + x + beta over p = 2^251 + 17*2^192 + 1
ST_P = 2**251 + 17 * 2**192 + 1
ST_N = 0x0800000000000010FFFFFFFFFFFFFFFFB781126DCAE7B2321E66A241ADC64D2F
ST_BETA = 0x06F21413EFBE40DE150E596D72F7A8C5609AD26C15C915C1F4CDFCB99CEE9E89
ST_G = (
    0x01EF15C18599971B7BECED415A40F0C7DEACFD9B0D1819E03D723D8BC943CFCA,
    0x005668060AA49730B7BE4801DF46EC62DE53ECD11ABE43A32873000C36E8DC1F,
)
assert (ST_G[1] ** 2 - ST_G[0] ** 3 - ST_G[0] - ST_BETA) % ST_P == 0, "STARK generator not on curve"
assert (K1_G[1] ** 2 - K1_G[0] ** 3 - 7) % K1_P == 0, "secp256k1 generator not on curve"

# ---------------------------------------------------------------- BIP32 (private derivation only)


def ser_p(P) -> bytes:
    return bytes([2 + (P[1] & 1)]) + P[0].to_bytes(32, "big")


def bip32(master_seed: bytes, path: str) -> bytes:
    I = hmac.new(b"Bitcoin seed", master_seed, hashlib.sha512).digest()
    k, c = int.from_bytes(I[:32], "big"), I[32:]
    assert 0 < k < K1_N
    for part in path.split("/")[1:]:
        hardened = part.endswith("'")
        i = int(part.rstrip("'")) + (2**31 if hardened else 0)
        data = (b"\x00" + k.to_bytes(32, "big")) if hardened else ser_p(ec_mul(k, K1_G, 0, K1_P))
        I = hmac.new(c, data + i.to_bytes(4, "big"), hashlib.sha512).digest()
        il = int.from_bytes(I[:32], "big")
        assert il < K1_N, "invalid child (probability 2^-127)"
        k, c = (il + k) % K1_N, I[32:]
        assert k != 0
    return k.to_bytes(32, "big")


# ---------------------------------------------------------------- Starknet key grinding


def grind_key(key_seed: bytes) -> int:
    """Starknet grindKey: sha256(seed || i as minimal big-endian bytes) until below the largest
    multiple of the curve order that fits in 256 bits, then reduce."""
    limit = 2**256 - (2**256 % ST_N)
    for i in range(100_000):
        ib = i.to_bytes(max(1, (i.bit_length() + 7) // 8), "big")
        v = int.from_bytes(hashlib.sha256(key_seed + ib).digest(), "big")
        if v < limit:
            return v % ST_N
    raise RuntimeError("grindKey: no key")


def stark_keys(master_seed: bytes, index: int):
    priv = grind_key(bip32(master_seed, f"m/44'/9004'/0'/0/{index}"))
    return priv, ec_mul(priv, ST_G, 1, ST_P)[0]


def ecdsa_keys(seed: bytes, index: int, profile: str):
    if profile in ("pq", "braavos"):
        return stark_keys(seed, index)
    if profile == "argentx":
        eth = int.from_bytes(bip32(seed, "m/44'/60'/0'/0/0"), "big")
        h = format(eth, "x")
        h = "0" + h if len(h) % 2 else h  # leading zero bytes dropped, as Argent X does
        return stark_keys(bytes.fromhex(h), index)
    raise ValueError(profile)


# ---------------------------------------------------------------- HKDF (RFC 5869)


def hkdf_sha512(ikm: bytes, salt: bytes, info: bytes, length: int) -> bytes:
    prk = hmac.new(salt, ikm, hashlib.sha512).digest()
    out, t, i = b"", b"", 1
    while len(out) < length:
        t = hmac.new(prk, t + info + bytes([i]), hashlib.sha512).digest()
        out += t
        i += 1
    return out[:length]


# ---------------------------------------------------------------- Falcon on-chain key encoding

Q, N = 12289, 512


def decode_pk(pk: bytes):
    assert len(pk) == 897 and pk[0] == 0x09, "not a Falcon-512 public key"
    bits = int.from_bytes(pk[1:], "big")
    total = 896 * 8
    h = [(bits >> (total - 14 * (i + 1))) & 0x3FFF for i in range(N)]
    assert all(v < Q for v in h)
    return h


def load_roots():
    roots = {int(k): v for k, v in json.loads(ROOTS.read_text()).items()}
    sqr1 = 1479
    assert sqr1 * sqr1 % Q == Q - 1
    # Level 2 is (sqrt(-1), -sqrt(-1)); at each level the even entries square to the level below
    # and the odd entries are their negations.
    assert roots[2] == [sqr1, Q - sqr1]
    for n in sorted(roots):
        w = roots[n]
        assert len(w) == n, f"root table size {n}"
        for i in range(n // 2):
            assert (w[2 * i] + w[2 * i + 1]) % Q == 0, "odd root is not the negation"
            if n > 2:
                assert w[2 * i] * w[2 * i] % Q == roots[n // 2][i], f"root table level {n} not consistent"
    assert all(pow(r, 1024, Q) == 1 and pow(r, 512, Q) == Q - 1 for r in roots[512]), "not primitive 1024th roots"
    assert len(set(roots[512])) == 512
    return roots


def ntt(f, roots):
    n = len(f)
    if n == 2:
        return [(f[0] + 1479 * f[1]) % Q, (f[0] - 1479 * f[1]) % Q]
    a, b = ntt(f[0::2], roots), ntt(f[1::2], roots)
    w, out = roots[n], [0] * n
    for i in range(n // 2):
        t = w[2 * i] * b[i] % Q
        out[2 * i], out[2 * i + 1] = (a[i] + t) % Q, (a[i] - t) % Q
    return out


def ntt_by_evaluation(f, roots):
    """Same values computed directly as f(root): checks the recursive NTT above."""
    w = roots[512]
    pts = [w[2 * (i // 2)] if i % 2 == 0 else (Q - w[2 * (i // 2)]) for i in range(N)]
    return [sum(c * pow(x, k, Q) for k, c in enumerate(f)) % Q for x in pts]


def pack512(vals):
    def half(chunk):
        acc = 0
        for c in reversed(chunk):
            acc = acc * Q + c
        return acc

    felts = [half(vals[18 * j : 18 * j + 9]) + (half(vals[18 * j + 9 : 18 * j + 18]) << 128) for j in range(28)]
    return felts + [half(vals[504:512])]


# ---------------------------------------------------------------- main


class FalconRef:
    def __init__(self):
        if not FALCON.exists():
            sys.exit(f"missing {FALCON}; run tools/independent-deriver/build.sh first")
        self.p = subprocess.Popen([str(FALCON)], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)

    def ask(self, line):
        self.p.stdin.write(line + "\n")
        self.p.stdin.flush()
        return self.p.stdout.readline().strip()

    def keygen(self, seed48: bytes):
        pk, sk = self.ask("keygen " + seed48.hex()).split()
        return bytes.fromhex(pk), bytes.fromhex(sk)

    def verify(self, pk: bytes, msg: bytes, sig: bytes) -> bool:
        return self.ask(f"verify {pk.hex()} {msg.hex()} {sig.hex()}") == "ok"


def compare_stdin():
    """Random differential mode (random-diff.mjs): JSON lines with words, index, profile and the
    keys the TypeScript kit derived; every field must match this implementation."""
    roots, falcon, n, bad = load_roots(), FalconRef(), 0, 0
    for line in sys.stdin:
        v = json.loads(line)
        seed = bip39_seed(v["words"])
        priv, pub = ecdsa_keys(seed, v["index"], v["profile"])
        pk, sk = falcon.keygen(hkdf_sha512(seed, PROFILE, f"falcon-512/noble/account/{v['index']}".encode(), 48))
        got = {
            "ecdsaPrivateKey": priv,
            "ecdsaPublicKey": pub,
            "falconPublicKey": pk.hex(),
            "falconSecretKeySha256": hashlib.sha256(sk).hexdigest(),
            "falconPublicKeyFelts": pack512(ntt(decode_pk(pk), roots)),
        }
        want = {
            "ecdsaPrivateKey": int(v["ecdsaPrivateKey"], 16),
            "ecdsaPublicKey": int(v["ecdsaPublicKey"], 16),
            "falconPublicKey": v["falconPublicKey"],
            "falconSecretKeySha256": v["falconSecretKeySha256"],
            "falconPublicKeyFelts": [int(x, 16) for x in v["falconPublicKeyFelts"]],
        }
        diff = [k for k in got if got[k] != want[k]]
        n += 1
        if diff:
            bad += 1
            print(f"FAIL  {v['profile']} index {v['index']}: {', '.join(diff)} differ  words: {v['words']}")
    print(f"{'ALL MATCH' if not bad else f'{bad} MISMATCHES'}: {n} random derivations")
    sys.exit(1 if bad or n == 0 else 0)


def main():
    if "--stdin" in sys.argv:
        return compare_stdin()
    vectors = json.loads(VECTORS.read_text())
    assert vectors["profile"] == PROFILE.decode()
    roots = load_roots()
    falcon = FalconRef()
    failures = 0

    def check(name, ok):
        nonlocal failures
        if not ok:
            failures += 1
            print("FAIL ", name)
        return ok

    for n, v in enumerate(vectors["keyVectors"]):
        idx, prof = int(v["index"]), v["profile"]
        label = f"key vector {n:2d} ({prof}, index {idx}, {v['source'][:32]})"
        seed = bip39_seed(v["words"])
        priv, pub = ecdsa_keys(seed, idx, prof)
        fseed = hkdf_sha512(seed, PROFILE, f"falcon-512/noble/account/{idx}".encode(), 48)
        pk, sk = falcon.keygen(fseed)
        h = decode_pk(pk)
        felts = pack512(ntt(h, roots))
        if n == 0:
            check("recursive NTT equals direct evaluation", ntt(h, roots) == ntt_by_evaluation(h, roots))
        ok = all(
            [
                check(f"{label}: ECDSA private key", priv == int(v["ecdsaPrivateKey"], 16)),
                check(f"{label}: ECDSA public key", pub == int(v["ecdsaPublicKey"], 16)),
                check(f"{label}: Falcon public key", pk.hex() == v["falconPublicKey"]),
                check(f"{label}: Falcon secret key", hashlib.sha256(sk).hexdigest() == v["falconSecretKeySha256"]),
                check(f"{label}: Falcon key felts", felts == [int(x, 16) for x in v["falconPublicKeyFelts"]]),
            ]
        )
        if ok:
            print("PASS ", label)

    for n, v in enumerate(vectors["sigVectors"]):
        msg = int(v["hash"], 16).to_bytes(32, "little")  # tx hash, 32 bytes little-endian
        pk, sig = bytes.fromhex(v["falconPublicKey"]), bytes.fromhex(v["signature"])
        good = check(f"sig vector {n}: Falcon reference verifier accepts it", falcon.verify(pk, msg, sig))
        bad_msg = bytearray(msg)
        bad_msg[0] ^= 1
        check(f"sig vector {n}: rejects it for another hash", not falcon.verify(pk, bytes(bad_msg), sig))
        if good:
            print(f"PASS  sig vector {n}")

    total = len(vectors["keyVectors"]) + len(vectors["sigVectors"])
    print(f"\n{'ALL MATCH' if failures == 0 else f'{failures} MISMATCHES'}: {len(vectors['keyVectors'])} key vectors, "
          f"{len(vectors['sigVectors'])} signature vectors ({total} total)")
    sys.exit(1 if failures else 0)


if __name__ == "__main__":
    main()
