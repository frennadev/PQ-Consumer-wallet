// The in-page provider on jup.ag: which `/order` requests it rebuilds and which it lets through.
// A wallet that is not Aetherbase (Phantom, Solflare) must reach Jupiter's own API untouched.
import { describe, it, expect, beforeAll } from "vitest";
import { CHANNEL_IN, CHANNEL_OUT } from "../src/shared/network.js";
import { USDC_MINT } from "../src/shared/solana-swap.js";
import { WSOL } from "../src/shared/solana-net.js";

const VAULT = "11111111111111111111111111111112";
const PHANTOM = "So11111111111111111111111111111111111111112";

const page = new EventTarget() as EventTarget & Record<string, any>;
page.location = { origin: "https://jup.ag", href: "https://jup.ag/", hostname: "jup.ag" };
page.postMessage = (data: unknown) => {
  queueMicrotask(() => page.dispatchEvent(Object.assign(new Event("message"), { data, source: page })));
};

/** What reached the network: the page's own fetch, before the wallet wrapped it. */
const network: string[] = [];
page.fetch = async (input: RequestInfo | URL) => {
  network.push(String(input));
  return new Response(JSON.stringify({ from: "jupiter" }), { status: 200 });
};
(globalThis as any).window = page;

const asked: string[] = [];
page.addEventListener("message", (e: any) => {
  if (e.data?.source !== CHANNEL_IN) return;
  const { id, type } = e.data;
  asked.push(type);
  const result = type === "solana_connect" ? { address: VAULT, cluster: "mainnet-beta" }
    : type === "solana_jupiterOrder" ? { transaction: "AQID", from: "aetherbase" }
    : null;
  page.postMessage({ source: CHANNEL_OUT, id, result });
});

let solana: any;
page.addEventListener("wallet-standard:register-wallet", (e: any) =>
  e.detail({ register: (w: any) => { if (String(w.name).endsWith("Solana")) solana = w; } }));

beforeAll(async () => { await import("../src/inpage.js"); });

const order = (taker: string) =>
  `https://jup.ag/api/ultra/v1/order?inputMint=${USDC_MINT}&outputMint=${WSOL}&amount=100000&taker=${taker}`;

async function send(url: string) {
  network.length = 0;
  asked.length = 0;
  const res = await page.fetch(url);
  return { body: await res.json(), network: [...network], asked: [...asked] };
}

describe("jup.ag /order", () => {
  it("lets Phantom's order through when Aetherbase is not connected", async () => {
    const r = await send(order(PHANTOM));
    expect(r.body).toEqual({ from: "jupiter" });
    expect(r.network).toEqual([order(PHANTOM)]);
    expect(r.asked).not.toContain("solana_jupiterOrder");
  });

  it("lets another wallet's order through while Aetherbase is connected", async () => {
    await solana.features["standard:connect"].connect();
    const r = await send(order(PHANTOM));
    expect(r.body).toEqual({ from: "jupiter" });
    expect(r.asked).not.toContain("solana_jupiterOrder");
  });

  it("rebuilds the vault's own order instead of sending it to Jupiter", async () => {
    const r = await send(order(VAULT));
    expect(r.body).toMatchObject({ from: "aetherbase" });
    expect(r.network).toEqual([]);
    expect(r.asked).toContain("solana_jupiterOrder");
  });
});
