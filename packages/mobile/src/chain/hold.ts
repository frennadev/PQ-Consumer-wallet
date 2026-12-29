/** In-memory prepared transactions. Nothing is submitted until the user confirms. */

export interface HeldTx {
  id: string;
  bytes: Uint8Array;
  owner: string;
  purse: string | null;
  imported: boolean;
  requested: string[];
  rebuild?: () => Promise<Uint8Array>;
}

const held = new Map<string, HeldTx>();
let seq = 1;

export function holdTransaction(row: Omit<HeldTx, "id">): string {
  const id = `hold-${seq++}`;
  held.set(id, { ...row, id });
  return id;
}

export function takeHold(id: string): HeldTx | null {
  return held.get(id) ?? null;
}

export function dropHold(id: string): void {
  const row = held.get(id);
  row?.bytes.fill(0);
  held.delete(id);
}

export function dropAllHolds(): void {
  for (const id of [...held.keys()]) dropHold(id);
}
