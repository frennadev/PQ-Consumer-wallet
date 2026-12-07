// What a dapp may ask the wallet to sign (threat model E1).
//
// A dapp may never call the account itself, nor the verifier switch guard. Every self entry point
// of HybridMigratableAccount changes keys, verifier or class, and `rotate_falcon_public_key`'s
// proof is a hybrid signature by the CURRENT ECDSA key plus the NEW Falcon key. A quantum attacker
// who can forge ECDSA can build that proof for their own Falcon key; if a site gets the user to
// approve that call, the user's own hybrid signature authorizes the takeover. Self-calls come
// only from the wallet's own flows (migration, rotation), which never go through dapp.ts.
import { GUARD_INSTANCE, same } from "@pq-vault/kit";

export class CallRefusedError extends Error {}

/** Contract addresses are below 2^251. Anything else is refused here rather than left to a library
 * that might reduce it modulo the field prime onto the account's own address. */
const ADDRESS_BOUND = 2n ** 251n;

export function assertDappCallsAllowed(calls: ReadonlyArray<{ contractAddress: string; entrypoint: string }>, account: string): void {
  for (const c of calls) {
    let to: bigint;
    try {
      to = BigInt(c.contractAddress);
    } catch {
      throw new CallRefusedError("bad contract address");
    }
    if (to <= 0n || to >= ADDRESS_BOUND) throw new CallRefusedError("bad contract address");
    if (same(to, account)) throw new CallRefusedError(`sites cannot make the account call itself (${c.entrypoint})`);
    if (same(to, GUARD_INSTANCE)) throw new CallRefusedError("sites cannot call the verifier switch guard");
  }
}
