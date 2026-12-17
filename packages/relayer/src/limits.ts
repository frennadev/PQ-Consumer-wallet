import { RelayRefuse } from "./policy.js";

/** In-memory limits. One Render instance is enough for the beta; a second instance would not share them. */
export class RateLimits {
  private globalHits: number[] = [];
  private vaultHits = new Map<string, number[]>();
  private initHits = new Map<string, number[]>();

  private ipHits = new Map<string, number[]>();
  private relayIpHits = new Map<string, number[]>();
  private initIpHits = new Map<string, number[]>();
  private initSpends: { t: number; lamports: number }[] = [];
  private protectVaultHits = new Map<string, number[]>();
  private protectIpHits = new Map<string, number[]>();
  private protectVaultSpends = new Map<string, { t: number; lamports: number }[]>();
  private protectIpSpends = new Map<string, { t: number; lamports: number }[]>();
  private protectSpends: { t: number; lamports: number }[] = [];
  private exposureIpHits = new Map<string, number[]>();
  private exposureGlobal: number[] = [];

  constructor(
    private perVaultPerMinute = 6,
    private globalPerMinute = 60,
    private initsPerHour = 3,
    private now: () => number = Date.now,
    private perIpPerMinute = 60,
    private relayPerIpPerMinute = 20,
    private initsPerIpPerHour = 3,
    private initLamportsPerHour = 1_000_000_000,
    /** Protect transactions for one vault. Separate from the per-minute relay cap. */
    private protectPerVaultPerHour = 12,
    /** Rent and fees a protect move may ask this relayer to spend for one vault. */
    private protectLamportsPerVaultPerDay = 500_000_000,
    private protectLamportsPerIpPerHour = 200_000_000,
    private protectLamportsPerHour = 1_000_000_000,
    private protectPerIpPerHour = 30,
    /** Public exposure reads. Separate from relay and RPC proxy quotas. */
    private exposurePerIpPerMinute = 30,
    private exposureGlobalPerMinute = 120,
  ) {}

  /**
   * A relay. Checked before anything is recorded: per IP, per vault, per new key,
   * and the global lamport budget for vault creates.
   */
  hitRelay(ip: string, vaults: string[], inits: string[], initLamports: number) {
    const t = this.now();
    const relay = this.relayIpHits.get(ip) ?? [];
    this.keep(relay, t, 60_000);
    if (relay.length >= this.relayPerIpPerMinute) throw new RelayRefuse("too many requests from this address");
    const ipInits = this.initIpHits.get(ip) ?? [];
    this.keep(ipInits, t, 3_600_000);
    if (inits.length && ipInits.length + inits.length > this.initsPerIpPerHour) {
      throw new RelayRefuse("too many new vaults from this address");
    }
    this.initSpends = this.initSpends.filter((row) => row.t > t - 3_600_000);
    const spent = this.initSpends.reduce((sum, row) => sum + row.lamports, 0);
    if (initLamports > 0 && spent + initLamports > this.initLamportsPerHour) {
      throw new RelayRefuse("vault creation budget is spent");
    }
    this.hit(vaults, inits);
    relay.push(t);
    this.relayIpHits.set(ip, relay);
    if (inits.length) {
      for (let i = 0; i < inits.length; i++) ipInits.push(t);
      this.initIpHits.set(ip, ipInits);
    }
    if (initLamports > 0) this.initSpends.push({ t, lamports: initLamports });
  }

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

  /**
   * A protect move. Counted before it is recorded. `lamports` is the budget for the
   * network fee plus new token accounts, not a charge to the wallet.
   */
  hitProtect(ip: string, vault: string, lamports: number) {
    if (!vault) throw new RelayRefuse("nothing for the vault to do");
    if (!Number.isFinite(lamports) || lamports < 0) throw new RelayRefuse("bad protect");
    const t = this.now();
    const hour = 3_600_000;
    const day = 86_400_000;
    const vaultHits = this.protectVaultHits.get(vault) ?? [];
    this.keep(vaultHits, t, hour);
    if (vaultHits.length >= this.protectPerVaultPerHour) throw new RelayRefuse("too many protect requests for this vault");
    const ipHits = this.protectIpHits.get(ip) ?? [];
    this.keep(ipHits, t, hour);
    if (ipHits.length >= this.protectPerIpPerHour) throw new RelayRefuse("too many protect requests from this address");
    const charge = (rows: { t: number; lamports: number }[], window: number) => {
      const live = rows.filter((row) => row.t > t - window);
      return { live, spent: live.reduce((sum, row) => sum + row.lamports, 0) };
    };
    const vaultSpend = charge(this.protectVaultSpends.get(vault) ?? [], day);
    if (vaultSpend.spent + lamports > this.protectLamportsPerVaultPerDay) throw new RelayRefuse("protect budget for this vault is spent");
    const ipSpend = charge(this.protectIpSpends.get(ip) ?? [], hour);
    if (ipSpend.spent + lamports > this.protectLamportsPerIpPerHour) throw new RelayRefuse("protect budget for this address is spent");
    const global = charge(this.protectSpends, hour);
    if (global.spent + lamports > this.protectLamportsPerHour) throw new RelayRefuse("protect budget is spent");
    vaultHits.push(t);
    this.protectVaultHits.set(vault, vaultHits);
    ipHits.push(t);
    this.protectIpHits.set(ip, ipHits);
    vaultSpend.live.push({ t, lamports });
    this.protectVaultSpends.set(vault, vaultSpend.live);
    ipSpend.live.push({ t, lamports });
    this.protectIpSpends.set(ip, ipSpend.live);
    global.live.push({ t, lamports });
    this.protectSpends = global.live;
  }

  /**
   * Record a relay. A protect move is capped on its own budget first, then on the
   * shared relay limits. If the protect budget is spent, the shared counters stay put.
   */
  admit(ip: string, seen: { vaults: string[]; inits: string[]; initLamports: number; protect?: { rentLamports: number } }) {
    if (seen.protect) this.hitProtect(ip, seen.vaults[0] ?? "", seen.protect.rentLamports);
    this.hitRelay(ip, seen.vaults, seen.inits, seen.initLamports);
  }

  /** A public exposure read. Does not spend the relay, protect, or RPC proxy budgets. */
  hitExposure(ip: string) {
    const t = this.now();
    this.keep(this.exposureGlobal, t, 60_000);
    if (this.exposureGlobal.length >= this.exposureGlobalPerMinute) throw new RelayRefuse("too many requests");
    const list = this.exposureIpHits.get(ip) ?? [];
    this.keep(list, t, 60_000);
    if (list.length >= this.exposurePerIpPerMinute) throw new RelayRefuse("too many requests");
    list.push(t);
    this.exposureIpHits.set(ip, list);
    this.exposureGlobal.push(t);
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
