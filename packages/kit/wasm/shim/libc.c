/* The few libc functions PQClean's Falcon-512 and FIPS 202 code use, for wasm32. */
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

void *memcpy(void *d, const void *s, size_t n) { uint8_t *a = d; const uint8_t *b = s; while (n--) *a++ = *b++; return d; }
void *memmove(void *d, const void *s, size_t n) {
    uint8_t *a = d; const uint8_t *b = s;
    if (a < b) { while (n--) *a++ = *b++; } else { a += n; b += n; while (n--) *--a = *--b; }
    return d;
}
void *memset(void *d, int c, size_t n) { uint8_t *a = d; while (n--) *a++ = (uint8_t)c; return d; }
int memcmp(const void *x, const void *y, size_t n) {
    const uint8_t *a = x, *b = y;
    for (; n; n--, a++, b++) if (*a != *b) return *a - *b;
    return 0;
}
size_t strlen(const char *s) { size_t n = 0; while (s[n]) n++; return n; }
void abort(void) { __builtin_trap(); }
void exit(int code) { (void)code; __builtin_trap(); } /* FIPS 202: allocation failure */

/* FIPS 202 allocates SHAKE contexts (200 or 208 bytes) and frees them after each use: a fixed
 * pool of 256-byte blocks is enough. Freed blocks are wiped. */
#define BLOCK 256
#define BLOCKS 16
static uint8_t pool[BLOCKS][BLOCK] __attribute__((aligned(16)));
static uint8_t used[BLOCKS];
void *malloc(size_t n) {
    if (n > BLOCK) abort();
    for (int i = 0; i < BLOCKS; i++) if (!used[i]) { used[i] = 1; return pool[i]; }
    abort();
}
void free(void *p) {
    if (!p) return;
    for (int i = 0; i < BLOCKS; i++) if (p == pool[i]) { memset(pool[i], 0, BLOCK); used[i] = 0; return; }
    abort();
}
