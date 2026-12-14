import { RelayRefuse } from "./policy.js";

/** In-memory limits. One Render instance is enough for the beta; a second instance would not share them. */
export class RateLimits {
  private globalHits: number[] = [];
  private vaultHits = new Map<string, number[]>();
  private initHits = new Map<string, number[]>();

  private ipHits = new Map<string, number[]>();

  constructor(
    private perVaultPerMinute = 6,
    private globalPerMinute = 60,
    private initsPerHour = 3,
    private now: () => number = Date.now,
    private perIpPerMinute = 60,
  ) {}

  hit(vaults: string[], inits: string[]) {
    const t = this.now();
    this.keep(this.globalHits, t, 60_000);
    if (this.globalHits.length >= this.globalPerMinute) throw new RelayRefuse("too many requests");
    const vaultLists = vaults.map((v) => {
      const list = this.vaultHits.get(v) ?? [];
      this.keep(list, t, 60_000);
      if (list.length >= this.perVaultPerMinute) throw new RelayRefuse("too many requests for this vault");
      return [v, list] as const;
    });
    const initLists = inits.map((id) => {
      const list = this.initHits.get(id) ?? [];
      this.keep(list, t, 3_600_000);
      if (list.length >= this.initsPerHour) throw new RelayRefuse("too many new vaults for this key");
      return [id, list] as const;
    });
    this.globalHits.push(t);
    for (const [v, list] of vaultLists) { list.push(t); this.vaultHits.set(v, list); }
    for (const [id, list] of initLists) { list.push(t); this.initHits.set(id, list); }
  }

  /** One JSON-RPC call counts once. A batch counts as its length. Separate from relay quotas. */
  hitIp(ip: string, calls = 1) {
    const t = this.now();
    const list = this.ipHits.get(ip) ?? [];
    this.keep(list, t, 60_000);
    if (list.length + calls > this.perIpPerMinute) throw new RelayRefuse("too many requests");
    for (let i = 0; i < calls; i++) list.push(t);
    this.ipHits.set(ip, list);
  }

  private keep(list: number[], now: number, windowMs: number) {
    while (list.length && list[0] <= now - windowMs) list.shift();
  }
}
