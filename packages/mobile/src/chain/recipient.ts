import {
  accountKind,
  classifyRecipient,
  isOffCurve,
  registryOwner,
  snsNameAccount,
  type RecipientCheck,
} from "../../../extension/src/shared/solana-ux";
import { TOKEN_2022_PROGRAM, TOKEN_PROGRAM } from "../../../extension/src/shared/solana-net";
import { associatedTokenAddress, b58decode, b58encode } from "../../../extension/src/shared/solana-vault";
import { base64ToBytes, rpc } from "./rpc";

export async function resolveRecipient(raw: string): Promise<{ address: string | null; domainMissing: boolean; error: string | null }> {
  const parsed = classifyRecipient(raw);
  if (parsed.kind === "empty") return { address: null, domainMissing: false, error: null };
  if (parsed.kind === "invalid") {
    return {
      address: null,
      domainMissing: false,
      error: parsed.reason === "subdomain"
        ? "Only a name like name.sol can be resolved here. Paste the address for anything else."
        : "That is not a Solana address.",
    };
  }
  if (parsed.kind === "address") return { address: parsed.address, domainMissing: false, error: null };
  try {
    const name = snsNameAccount(parsed.domain);
    const info = await rpc<{ value: { data?: [string, string] } | null }>("getAccountInfo", [name, { encoding: "base64" }]);
    const data = info.value?.data?.[0] ? base64ToBytes(info.value.data[0]) : null;
    const owner = data ? registryOwner(data) : null;
    if (!owner) return { address: null, domainMissing: true, error: "No .sol name is registered for that." };
    return { address: owner, domainMissing: false, error: null };
  } catch {
    return { address: null, domainMissing: false, error: "Could not look up that .sol name right now." };
  }
}

export async function checkRecipient(address: string, mint?: string): Promise<RecipientCheck> {
  try {
    const info = await rpc<{ value: { executable?: boolean; owner?: string; lamports?: number; data?: [string, string] } | null }>(
      "getAccountInfo",
      [address, { encoding: "base64" }],
    );
    const value = info.value;
    const dataLength = value?.data?.[0] ? atob(value.data[0]).length : 0;
    const kind = accountKind(
      value
        ? { executable: !!value.executable, owner: value.owner || "", dataLength }
        : null,
    );
    let tokenAccount: RecipientCheck["tokenAccount"];
    let tokenProgram: string | undefined;
    if (mint && mint !== "SOL") {
      const program = (await rpc<{ value: { owner?: string } | null }>("getAccountInfo", [mint, { encoding: "base64" }]).catch(() => ({ value: null }))).value?.owner;
      tokenProgram = program === TOKEN_2022_PROGRAM ? TOKEN_2022_PROGRAM : TOKEN_PROGRAM;
      const ata = b58encode(associatedTokenAddress(b58decode(address), b58decode(mint), b58decode(tokenProgram)));
      const ataInfo = await rpc<{ value: unknown }>("getAccountInfo", [ata, { encoding: "base64" }]).catch(() => ({ value: null }));
      tokenAccount = ataInfo.value ? "exists" : "missing";
    }
    return {
      address,
      exists: !!value,
      executable: !!value?.executable,
      owner: value?.owner || "",
      kind,
      offCurve: isOffCurve(address),
      tokenAccount,
      tokenProgram,
    };
  } catch {
    return { address, exists: false, executable: false, owner: "", kind: "empty", offCurve: isOffCurve(address) };
  }
}
