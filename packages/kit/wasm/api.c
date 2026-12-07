/* WebAssembly API over PQClean crypto_sign/falcon-512/clean (constant-time integer-emulated
 * floating point). JS writes inputs into the exported `io` buffer and passes offsets.
 * Randomness comes from the JS import env.random (crypto.getRandomValues); for deterministic
 * keygen JS serves the 48-byte seed through it, exactly as the reference keygen reads it. */
#include <stddef.h>
#include <stdint.h>
#include "api.h"

__attribute__((import_module("env"), import_name("random"))) void js_random(uint8_t *out, size_t n);
int PQCLEAN_randombytes(uint8_t *out, size_t n) { js_random(out, n); return 0; }

static uint8_t io[8192] __attribute__((aligned(16)));

__attribute__((export_name("io"))) uint8_t *io_ptr(void) { return io; }

__attribute__((export_name("keypair"))) int keypair(uint32_t pk, uint32_t sk) {
    return PQCLEAN_FALCON512_CLEAN_crypto_sign_keypair(io + pk, io + sk);
}

/* Returns the signature length, or 0 on failure. */
__attribute__((export_name("sign"))) uint32_t sign(uint32_t sig, uint32_t m, uint32_t mlen, uint32_t sk) {
    size_t siglen = 0;
    if (PQCLEAN_FALCON512_CLEAN_crypto_sign_signature(io + sig, &siglen, io + m, mlen, io + sk)) return 0;
    return (uint32_t)siglen;
}

__attribute__((export_name("verify"))) int verify(uint32_t sig, uint32_t siglen, uint32_t m, uint32_t mlen, uint32_t pk) {
    return PQCLEAN_FALCON512_CLEAN_crypto_sign_verify(io + sig, siglen, io + m, mlen, io + pk) == 0;
}
