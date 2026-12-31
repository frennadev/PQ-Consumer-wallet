/** What this phone sent on a network whose public nodes cannot search by address. */
import { getLocal, setLocal } from "../../../extension/src/background/store";
import type { ActivityItem } from "./activity";
import type { SideNetwork } from "./networks";

export interface SentRecord { hash: string; walletId: string; at: number; title: string; detail: string; mint: string; status?: "confirmed" | "failed" }

export function sentRecords(network: SideNetwork, key: string, statusOf: (hash: string) => Promise<"pending" | "confirmed" | "failed">) {
  const slot = key as never;
  const read = async () => ((await getLocal(slot)) as SentRecord[] | undefined) ?? [];
  let writing: Promise<unknown> = Promise.resolve();
  const change = (edit: (rows: SentRecord[]) => SentRecord[]) => {
    const run = writing.catch(() => undefined).then(async () => setLocal(slot, edit(await read()).slice(-80) as never));
    writing = run;
    return run;
  };
  return {
    remember: (row: SentRecord) => change((rows) => [...rows, row]),
    forget: (walletId: string) => change((rows) => rows.filter((row) => row.walletId !== walletId)),
    async activity(walletId: string): Promise<ActivityItem[]> {
      const mine = (await read()).filter((row) => row.walletId === walletId);
      const settled = new Map<string, "confirmed" | "failed">();
      await Promise.all(mine.filter((row) => !row.status).slice(-8).map(async (row) => {
        const status = await statusOf(row.hash).catch(() => "pending" as const);
        if (status !== "pending") settled.set(row.hash, status);
      }));
      if (settled.size) await change((rows) => rows.map((row) => ({ ...row, status: settled.get(row.hash) ?? row.status })));
      return mine.map((row) => {
        const status = settled.get(row.hash) ?? row.status;
        return { signature: row.hash, slot: 0, time: row.at, programs: [], network, mint: row.mint, pending: !status, status: status ?? "confirmed", title: row.title, detail: row.detail };
      });
    },
  };
}
