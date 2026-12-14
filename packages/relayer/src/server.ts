// HTTP entry. Bind 0.0.0.0:$PORT. The fee-payer secret is only read from the
// environment and is never written to a response or a log line.
import http from "node:http";
import { Connection, Keypair, PublicKey, Transaction as LegacyTx, VersionedTransaction } from "@solana/web3.js";
import { inspect, VAULT_PROGRAM_ID, RelayRefuse, type OpenTokenAccount } from "./policy.js";
import { RateLimits } from "./limits.js";

export interface RelayerOptions {
  cluster: string;
  programId: string;
  /** Null until RELAYER_FEE_PAYER and SOLANA_RPC_URL are both set. Health still returns 200. */
  feePayer: Keypair | null;
  rpcUrl: string | null;
  limits: RateLimits;
  send?: (bytes: Uint8Array) => Promise<string>;
}

function json(res: http.ServerResponse, status: number, body: unknown) {
  const raw = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(raw) });
  res.end(raw);
}

async function readBody(req: http.IncomingMessage, max = 4096): Promise<string> {
  const chunks: Buffer[] = [];
  let n = 0;
  for await (const chunk of req) {
    const buf = Buffer.from(chunk);
    n += buf.length;
    if (n > max) throw new RelayRefuse("transaction is too large");
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString("utf8");
}

const TOKEN_PROGRAM = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const TOKEN_2022_PROGRAM = new PublicKey("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");

async function loadTokenAccounts(rpcUrl: string, owner: PublicKey): Promise<OpenTokenAccount[]> {
  const conn = new Connection(rpcUrl, "confirmed");
  const open: OpenTokenAccount[] = [];
  try {
    for (const programId of [TOKEN_PROGRAM, TOKEN_2022_PROGRAM]) {
      const page = await conn.getTokenAccountsByOwner(owner, { programId });
      for (const row of page.value) {
        if (row.account.data.length < 72) continue;
        open.push({ address: row.pubkey, amount: row.account.data.readBigUInt64LE(64) });
      }
    }
  } catch {
    throw new RelayRefuse("could not check token accounts");
  }
  return open;
}

async function loadTable(rpcUrl: string | null, key: PublicKey): Promise<Uint8Array | null> {
  if (!rpcUrl) return null;
  const info = await new Connection(rpcUrl, "confirmed").getAccountInfo(key);
  return info ? new Uint8Array(info.data) : null;
}

export function createServer(opts: RelayerOptions) {
  const program = new PublicKey(opts.programId);
  return http.createServer(async (req, res) => {
    try {
      const url = req.url?.split("?")[0];
      if (req.method === "GET" && url === "/health") {
        json(res, 200, { ok: true, cluster: opts.cluster, programId: opts.programId, configured: !!opts.feePayer && !!opts.rpcUrl });
        return;
      }
      if (req.method === "GET" && url === "/v1/info") {
        if (!opts.feePayer) return json(res, 503, { error: "relayer is not configured" });
        json(res, 200, { feePayer: opts.feePayer.publicKey.toBase58(), programId: opts.programId, cluster: opts.cluster });
        return;
      }
      if (req.method === "POST" && url === "/v1/relay") {
        if (!opts.feePayer || !opts.rpcUrl) return json(res, 503, { error: "relayer is not configured" });
        const payload = JSON.parse(await readBody(req)) as { transaction?: string };
        if (!payload.transaction) throw new RelayRefuse("missing transaction");
        const bytes = Buffer.from(payload.transaction, "base64");
        const rpcUrl = opts.rpcUrl;
        const seen = await inspect(
          bytes,
          opts.feePayer.publicKey,
          program,
          (key) => loadTable(rpcUrl, key),
          (owner) => loadTokenAccounts(rpcUrl, owner),
        );
        opts.limits.hit(seen.vaults, seen.inits);
        const txBytes = Uint8Array.from(bytes);
        const signed = signUntouched(txBytes, opts.feePayer);
        const signature = opts.send ? await opts.send(signed) : await sendRpc(opts.rpcUrl, signed);
        json(res, 200, { signature });
        return;
      }
      json(res, 404, { error: "not found" });
    } catch (e) {
      const message = e instanceof RelayRefuse || e instanceof SyntaxError ? (e instanceof Error ? e.message : "bad request") : "relay failed";
      if (!(e instanceof RelayRefuse) && !(e instanceof SyntaxError)) console.error("relay failed");
      json(res, 400, { error: message });
    }
  });
}

/** Adds the fee-payer signature and does not change the message. */
function signUntouched(bytes: Uint8Array, feePayer: Keypair): Uint8Array {
  try {
    const tx = VersionedTransaction.deserialize(bytes);
    const before = Buffer.from(tx.message.serialize());
    tx.sign([feePayer]);
    if (!Buffer.from(tx.message.serialize()).equals(before)) throw new RelayRefuse("message changed");
    return tx.serialize();
  } catch (e) {
    if (e instanceof RelayRefuse) throw e;
    const tx = LegacyTx.from(bytes);
    const before = tx.serializeMessage();
    tx.partialSign(feePayer);
    if (!tx.serializeMessage().equals(before)) throw new RelayRefuse("message changed");
    return tx.serialize();
  }
}

async function sendRpc(rpcUrl: string, bytes: Uint8Array): Promise<string> {
  const res = await fetch(rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "sendTransaction",
      params: [Buffer.from(bytes).toString("base64"), { encoding: "base64", skipPreflight: false }],
    }),
  });
  const body = await res.json() as { result?: string; error?: { message?: string } };
  if (!body.result) throw new RelayRefuse(body.error?.message || "the cluster rejected the transaction");
  return body.result;
}

export function listen(server: http.Server) {
  const port = Number(process.env.PORT || 10000);
  server.listen(port, "0.0.0.0");
  return port;
}

export { VAULT_PROGRAM_ID };
