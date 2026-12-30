// EIP-1193 helpers for X Layer. Pure checks the injected provider and the background share.
import { XLAYER_CHAIN_ID, XLAYER_CHAIN_ID_HEX, XLAYER_NAME, OKB_DECIMALS, OKB_SYMBOL, XLAYER_RPCS, XLAYER_EXPLORER, isXLayerChainId, parseChainId } from "./xlayer-net.js";

export const XLAYER_ADD_CHAIN = {
  chainId: XLAYER_CHAIN_ID_HEX,
  chainName: XLAYER_NAME,
  nativeCurrency: { name: "OKB", symbol: OKB_SYMBOL, decimals: OKB_DECIMALS },
  rpcUrls: [...XLAYER_RPCS],
  blockExplorerUrls: [XLAYER_EXPLORER],
};

export function switchChainResult(chainId: unknown): { ok: true; chainId: string } | { ok: false; code: number; message: string } {
  if (isXLayerChainId(chainId)) return { ok: true, chainId: XLAYER_CHAIN_ID_HEX };
  const parsed = parseChainId(chainId);
  return {
    ok: false,
    code: 4902,
    message: parsed == null
      ? "This wallet can switch to X Layer (chain 196) only."
      : `This wallet can switch to X Layer (chain 196) only. The site asked for chain ${parsed}.`,
  };
}

export function addChainResult(params: unknown): { ok: true; chainId: string } | { ok: false; code: number; message: string } {
  const row = params && typeof params === "object" ? params as { chainId?: unknown } : {};
  return switchChainResult(row.chainId);
}

export { XLAYER_CHAIN_ID, XLAYER_CHAIN_ID_HEX };
