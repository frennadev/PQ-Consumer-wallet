/* Falcon-512 via the PQClean reference implementation (crypto_sign/falcon-512/clean), for the
 * independent derivation check (gate 6). Reads commands on stdin, one per line:
 *   keygen <seed hex, 48 bytes>             -> "<public key hex> <secret key hex>"
 *   verify <pk hex> <message hex> <sig hex> -> "ok" or "bad"
 * keygen feeds the 48-byte seed to crypto_sign_keypair as its randombytes() output, which is how
 * the Falcon reference seeds its SHAKE-256 keygen PRNG. */
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "api.h"

static uint8_t seed_buf[48];
static int seed_ready = 0;

int PQCLEAN_randombytes(uint8_t *out, size_t n) {
    if (!seed_ready || n != sizeof seed_buf) { fprintf(stderr, "unexpected randombytes(%zu)\n", n); exit(3); }
    memcpy(out, seed_buf, n);
    seed_ready = 0;
    return 0;
}

static size_t unhex(const char *s, uint8_t *out, size_t max) {
    size_t n = strlen(s) / 2;
    if (strlen(s) % 2 || n > max) { fprintf(stderr, "bad hex\n"); exit(2); }
    for (size_t i = 0; i < n; i++) { unsigned v; sscanf(s + 2 * i, "%2x", &v); out[i] = (uint8_t)v; }
    return n;
}
static void hex(const uint8_t *b, size_t n) { for (size_t i = 0; i < n; i++) printf("%02x", b[i]); }

int main(void) {
    static char line[1 << 16];
    static uint8_t pk[PQCLEAN_FALCON512_CLEAN_CRYPTO_PUBLICKEYBYTES], sk[PQCLEAN_FALCON512_CLEAN_CRYPTO_SECRETKEYBYTES];
    static uint8_t msg[4096], sig[4096];
    while (fgets(line, sizeof line, stdin)) {
        char *cmd = strtok(line, " \n"), *a = strtok(NULL, " \n"), *b = strtok(NULL, " \n"), *c = strtok(NULL, " \n");
        if (!cmd) continue;
        if (!strcmp(cmd, "keygen") && a) {
            if (unhex(a, seed_buf, sizeof seed_buf) != 48) { fprintf(stderr, "seed must be 48 bytes\n"); return 2; }
            seed_ready = 1;
            if (PQCLEAN_FALCON512_CLEAN_crypto_sign_keypair(pk, sk)) { printf("error\n"); continue; }
            hex(pk, sizeof pk); printf(" "); hex(sk, sizeof sk); printf("\n");
        } else if (!strcmp(cmd, "verify") && a && b && c) {
            unhex(a, pk, sizeof pk);
            size_t ml = unhex(b, msg, sizeof msg), sl = unhex(c, sig, sizeof sig);
            printf(PQCLEAN_FALCON512_CLEAN_crypto_sign_verify(sig, sl, msg, ml, pk) == 0 ? "ok\n" : "bad\n");
        } else { fprintf(stderr, "bad command\n"); return 2; }
        fflush(stdout);
    }
    return 0;
}
