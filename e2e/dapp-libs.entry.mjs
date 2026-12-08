// Test dapp built on the libraries real Starknet dapps use: get-starknet (wallet discovery, the
// same scan starknet-react and starknetkit run) and starknet.js WalletAccount (connect, sign,
// execute). Bundled by e2e/run.mjs and loaded into a local page.
import { getStarknet } from "@starknet-io/get-starknet-core";
import { WalletAccount, RpcProvider } from "starknet";

let account = null;
const provider = new RpcProvider({ nodeUrl: `${location.origin}/rpc` });

window.dappLibs = {
  /** What a "Connect wallet" list shows. */
  async discover() {
    const wallets = await getStarknet().getAvailableWallets();
    return wallets.map((w) => ({ id: w.id, name: w.name, hasIcon: typeof w.icon === "string" && w.icon.startsWith("data:image/") }));
  },
  /** Connect through get-starknet, then wrap the wallet in a starknet.js WalletAccount. */
  async connect(id) {
    const wallet = (await getStarknet().getAvailableWallets()).find((w) => w.id === id);
    if (!wallet) throw new Error(`wallet ${id} not found`);
    account = await WalletAccount.connect(provider, wallet);
    return account.address;
  },
  async signMessage(td) {
    const sig = await account.signMessage(td);
    return Array.isArray(sig) ? sig.map(String) : sig;
  },
  async execute(calls) {
    const r = await account.execute(calls);
    return r.transaction_hash;
  },
};
