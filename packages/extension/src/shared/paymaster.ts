// SNIP-29 paymaster bodies. The API key is not in these objects. The relayer adds
// it from the environment when it forwards the call. Sponsored mode only.

export const AVNU_MAINNET = "https://starknet.paymaster.avnu.fi";
export const AVNU_SEPOLIA = "https://sepolia.paymaster.avnu.fi";

export interface PaymasterCall {
  to: string;
  selector: string;
  calldata: string[];
}

export function paymasterHost(network: "mainnet" | "sepolia", override?: string): string {
  const raw = (override ?? "").trim().replace(/\/$/, "");
  if (raw) {
    let url: URL;
    try { url = new URL(raw); }
    catch { throw new Error("Paymaster URL must be https"); }
    if (url.protocol !== "https:") throw new Error("Paymaster URL must be https");
    return url.origin;
  }
  return network === "sepolia" ? AVNU_SEPOLIA : AVNU_MAINNET;
}

export function sponsoredDeploy(deployment: {
  address: string;
  classHash: string;
  salt: string;
  calldata: string[];
}): { method: "paymaster_buildTransaction"; params: Record<string, unknown> } {
  return {
    method: "paymaster_buildTransaction",
    params: {
      transaction: {
        type: "deploy",
        deployment: {
          address: deployment.address,
          class_hash: deployment.classHash,
          salt: deployment.salt,
          calldata: deployment.calldata,
          version: 1,
          unique: "0x0",
        },
      },
      parameters: { version: "0x1", fee_mode: { mode: "sponsored" } },
    },
  };
}

export function sponsoredInvoke(userAddress: string, calls: PaymasterCall[]): { method: "paymaster_buildTransaction"; params: Record<string, unknown> } {
  return {
    method: "paymaster_buildTransaction",
    params: {
      transaction: {
        type: "invoke",
        invoke: { user_address: userAddress, calls },
      },
      parameters: { version: "0x1", fee_mode: { mode: "sponsored" } },
    },
  };
}

/** Deploy the account and run the upgrade calls in one sponsored transaction. */
export function sponsoredDeployAndInvoke(deployment: {
  address: string;
  classHash: string;
  salt: string;
  calldata: string[];
}, calls: PaymasterCall[]): { method: "paymaster_buildTransaction"; params: Record<string, unknown> } {
  return {
    method: "paymaster_buildTransaction",
    params: {
      transaction: {
        type: "deploy_and_invoke",
        deployment: {
          address: deployment.address,
          class_hash: deployment.classHash,
          salt: deployment.salt,
          calldata: deployment.calldata,
          version: 1,
          unique: "0x0",
        },
        invoke: { user_address: deployment.address, calls },
      },
      parameters: { version: "0x1", fee_mode: { mode: "sponsored" } },
    },
  };
}

export function executeSponsored(transaction: Record<string, unknown>, parameters?: Record<string, unknown>): { method: "paymaster_executeTransaction"; params: Record<string, unknown> } {
  return {
    method: "paymaster_executeTransaction",
    params: {
      transaction,
      parameters: parameters ?? { version: "0x1", fee_mode: { mode: "sponsored" } },
    },
  };
}

/** True when a string contains something that looks like a paymaster key. Used by tests. */
export function bodyMentionsSecret(body: unknown, secret: string): boolean {
  if (!secret) return false;
  return JSON.stringify(body).includes(secret);
}
