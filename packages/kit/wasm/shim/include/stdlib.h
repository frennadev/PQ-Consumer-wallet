/* Minimal freestanding stdlib for the Falcon WebAssembly build. */
#ifndef PQV_STDLIB_H
#define PQV_STDLIB_H
#include <stddef.h>
void *malloc(size_t n);
void free(void *p);
void abort(void) __attribute__((noreturn));
void exit(int code) __attribute__((noreturn));
#endif
