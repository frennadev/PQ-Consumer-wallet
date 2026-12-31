/** Calldata for Uniswap V3's QuoterV2 and SwapRouter02. Pure. */
import { encodeCall, pad32, padAddress, selector, strip0x } from "../../../extension/src/shared/xlayer-codec";
import { encodeV3ExactInputSingle } from "../../../extension/src/shared/xlayer-swap";

/** Coins in order, with the pool fee between each pair. */
export interface Route { path: string[]; fees: number[] }

/** SwapRouter02's word for itself: the coins wait there for the next step of the same transaction. */
const ROUTER_ITSELF = "0x0000000000000000000000000000000000000002";
const padRight = (hex: string) => hex.padEnd(Math.ceil(hex.length / 64) * 64, "0");
const bytesArg = (hex: string) => pad32(BigInt(hex.length / 2)) + padRight(hex);

export const packPath = ({ path, fees }: Route) => path.map((coin, i) => strip0x(coin).toLowerCase() + (i < fees.length ? fees[i]!.toString(16).padStart(6, "0") : "")).join("");

export const encodeQuote = (route: Route, amountIn: bigint) => encodeCall("quoteExactInput(bytes,uint256)", [pad32(64n), pad32(amountIn), bytesArg(packPath(route))]);

/** One transaction that swaps, and unwraps when plain ETH is wanted. It cannot run after `deadline`. */
export function encodeSwap(args: { route: Route; to: string; amountIn: bigint; minOut: bigint; deadline: bigint; nativeOut: boolean }): string {
  const { route, amountIn, minOut } = args;
  const recipient = args.nativeOut ? ROUTER_ITSELF : args.to;
  const swap = route.fees.length === 1
    ? encodeV3ExactInputSingle({ tokenIn: route.path[0]!, tokenOut: route.path[1]!, fee: route.fees[0]!, recipient, amountIn, minOut })
    : encodeCall("exactInput((bytes,address,uint256,uint256))", [pad32(32n), pad32(128n), padAddress(recipient), pad32(amountIn), pad32(minOut), bytesArg(packPath(route))]);
  const calls = [swap, ...(args.nativeOut ? [encodeCall("unwrapWETH9(uint256,address)", [pad32(minOut), padAddress(args.to)])] : [])].map((call) => bytesArg(strip0x(call)));
  let at = calls.length * 32;
  const offsets = calls.map((call) => { const here = pad32(BigInt(at)); at += call.length / 2; return here; });
  return selector("multicall(uint256,bytes[])") + pad32(args.deadline) + pad32(64n) + pad32(BigInt(calls.length)) + offsets.join("") + calls.join("");
}
