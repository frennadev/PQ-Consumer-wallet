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
  private sponsoredSpends: { t: number; lamports: number }[] = [];
  private rpcGlobal: number[] = [];
  private holderIpHits = new Map<string, number[]>();
  private holderGlobal: number[] = [];
  private simulateIpHits = new Map<string, number[]>();
  /** Standard-tier sponsored relays per IP per UTC day. A fresh vault does not reset this. */
  private ipDay = new Map<string, { day: string; count: number }>();
  private starknetIpHits = new Map<string, number[]>();
  private starknetGlobal: number[] = [];
  private starknetFriSpends: { t: number; fri: string }[] = [];
  private starknetDeployIpDay = new Map<string, { day: string; count: number }>();
  private proposalVaultHits = new Map<string, number[]>();
  private proposalSignerHits = new Map<string, number[]>();
  private proposalIpHits = new Map<string, number[]>();
  private proposalGlobalHits: number[] = [];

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
    /** Process-wide lamports the fee payer may sponsor in one hour, not counting vault rent. */
    private sponsoredLamportsPerHour = 20_000_000,
    private rpcGlobalPerMinute = 300,
    private holderPerIpPerMinute = 30,
    private holderGlobalPerMinute = 120,
    private simulatePerIpPerMinute = 10,
    private starknetPerIpPerMinute = 20,
    private starknetGlobalPerMinute = 60,
    private starknetFriPerHour = 50n * 10n ** 18n,
    private starknetDeploysPerIpPerDay = 5,
    /** New proposals opened for one vault per hour. Accepts and approves use the per-vault relay cap. */
    private proposalsPerVaultPerHour = 24,
    private proposalsPerSignerPerHour = 24,
    private proposalsPerIpPerHour = 48,
    private proposalsGlobalPerHour = 240,
  ) {}

  snapshot() {
    return {
      globalHits: this.globalHits,
      vaultHits: [...this.vaultHits],
      initHits: [...this.initHits],
      ipHits: [...this.ipHits],
      relayIpHits: [...this.relayIpHits],
      initIpHits: [...this.initIpHits],
      initSpends: this.initSpends,
      protectVaultHits: [...this.protectVaultHits],
      protectIpHits: [...this.protectIpHits],
      protectVaultSpends: [...this.protectVaultSpends],
      protectIpSpends: [...this.protectIpSpends],
      protectSpends: this.protectSpends,
      exposureIpHits: [...this.exposureIpHits],
      exposureGlobal: this.exposureGlobal,
      sponsoredSpends: this.sponsoredSpends,
      rpcGlobal: this.rpcGlobal,
      holderIpHits: [...this.holderIpHits],
      holderGlobal: this.holderGlobal,
      simulateIpHits: [...this.simulateIpHits],
      ipDay: [...this.ipDay],
      starknetIpHits: [...this.starknetIpHits],
      starknetGlobal: this.starknetGlobal,
      starknetFriSpends: this.starknetFriSpends,
      starknetDeployIpDay: [...this.starknetDeployIpDay],
      proposalVaultHits: [...this.proposalVaultHits],
      proposalSignerHits: [...this.proposalSignerHits],
      proposalIpHits: [...this.proposalIpHits],
      proposalGlobalHits: this.proposalGlobalHits,
    };
  }

  restore(raw: ReturnType<RateLimits["snapshot"]> | null | undefined) {
    if (!raw) return;
    this.globalHits = raw.globalHits ?? [];
    this.vaultHits = new Map(raw.vaultHits ?? []);
    this.initHits = new Map(raw.initHits ?? []);
    this.ipHits = new Map(raw.ipHits ?? []);
    this.relayIpHits = new Map(raw.relayIpHits ?? []);
    this.initIpHits = new Map(raw.initIpHits ?? []);
    this.initSpends = raw.initSpends ?? [];
    this.protectVaultHits = new Map(raw.protectVaultHits ?? []);
    this.protectIpHits = new Map(raw.protectIpHits ?? []);
    this.protectVaultSpends = new Map(raw.protectVaultSpends ?? []);
    this.protectIpSpends = new Map(raw.protectIpSpends ?? []);
    this.protectSpends = raw.protectSpends ?? [];
    this.exposureIpHits = new Map(raw.exposureIpHits ?? []);
    this.exposureGlobal = raw.exposureGlobal ?? [];
    this.sponsoredSpends = raw.sponsoredSpends ?? [];
    this.rpcGlobal = raw.rpcGlobal ?? [];
    this.holderIpHits = new Map(raw.holderIpHits ?? []);
    this.holderGlobal = raw.holderGlobal ?? [];
    this.simulateIpHits = new Map(raw.simulateIpHits ?? []);
    this.ipDay = new Map(raw.ipDay ?? []);
    this.starknetIpHits = new Map(raw.starknetIpHits ?? []);
    this.starknetGlobal = raw.starknetGlobal ?? [];
    this.starknetFriSpends = raw.starknetFriSpends ?? [];
    this.starknetDeployIpDay = new Map(raw.starknetDeployIpDay ?? []);
    this.proposalVaultHits = new Map(raw.proposalVaultHits ?? []);
    this.proposalSignerHits = new Map((raw as { proposalSignerHits?: [string, number[]][] }).proposalSignerHits ?? []);
    this.proposalIpHits = new Map((raw as { proposalIpHits?: [string, number[]][] }).proposalIpHits ?? []);
    this.proposalGlobalHits = (raw as { proposalGlobalHits?: number[] }).proposalGlobalHits ?? [];
  }

  /** Override Starknet sponsor budgets after construction (env-driven). */
  configureProposalLimits(opts: {
    proposalsPerVaultPerHour?: number;
    proposalsPerSignerPerHour?: number;
    proposalsPerIpPerHour?: number;
    proposalsGlobalPerHour?: number;
  }) {
    if (opts.proposalsPerVaultPerHour != null) this.proposalsPerVaultPerHour = opts.proposalsPerVaultPerHour;
    if (opts.proposalsPerSignerPerHour != null) this.proposalsPerSignerPerHour = opts.proposalsPerSignerPerHour;
    if (opts.proposalsPerIpPerHour != null) this.proposalsPerIpPerHour = opts.proposalsPerIpPerHour;
    if (opts.proposalsGlobalPerHour != null) this.proposalsGlobalPerHour = opts.proposalsGlobalPerHour;
  }

  configureStarknetSponsor(opts: { friPerHour?: bigint; deploysPerIpPerDay?: number; perIpPerMinute?: number; globalPerMinute?: number }) {
    if (opts.friPerHour != null) this.starknetFriPerHour = opts.friPerHour;
    if (opts.deploysPerIpPerDay != null) this.starknetDeploysPerIpPerDay = opts.deploysPerIpPerDay;
    if (opts.perIpPerMinute != null) this.starknetPerIpPerMinute = opts.perIpPerMinute;
    if (opts.globalPerMinute != null) this.starknetGlobalPerMinute = opts.globalPerMinute;
  }

  /**
   * A relay. Checked before anything is recorded: per IP, per vault, per new key,
   * and the global lamport budget for vault creates.
   */
  hitRelay(ip: string, vaults: string[], inits: string[], initLamports: number, alreadyCounted = false) {
    const t = this.now();
    const relay = this.relayIpHits.get(ip) ?? [];
    this.keep(relay, t, 60_000);
    if (!alreadyCounted && relay.length >= this.relayPerIpPerMinute) throw new RelayRefuse("too many requests from this address");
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
    this.hit(vaults, inits, alreadyCounted);
    if (!alreadyCounted) {
      relay.push(t);
      this.relayIpHits.set(ip, relay);
    }
    if (inits.length) {
      for (let i = 0; i < inits.length; i++) ipInits.push(t);
      this.initIpHits.set(ip, ipInits);
    }
    if (initLamports > 0) this.initSpends.push({ t, lamports: initLamports });
  }

  hit(vaults: string[], inits: string[], alreadyCounted = false) {
    const t = this.now();
    this.keep(this.globalHits, t, 60_000);
    if (!alreadyCounted && this.globalHits.length >= this.globalPerMinute) throw new RelayRefuse("too many requests");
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
    if (!alreadyCounted) this.globalHits.push(t);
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
  /** Count the caller before any inspect RPC. Vault caps still run after inspect. */
  preAdmit(ip: string) {
    const t = this.now();
    const relay = this.relayIpHits.get(ip) ?? [];
    this.keep(relay, t, 60_000);
    if (relay.length >= this.relayPerIpPerMinute) throw new RelayRefuse("too many requests from this address");
    this.keep(this.globalHits, t, 60_000);
    if (this.globalHits.length >= this.globalPerMinute) throw new RelayRefuse("too many requests");
    relay.push(t);
    this.relayIpHits.set(ip, relay);
    this.globalHits.push(t);
  }

  admit(ip: string, seen: {
    vaults: string[];
    inits: string[];
    initLamports: number;
    proposalCreates?: number;
    proposalSigners?: string[];
    protect?: { rentLamports: number };
    sponsorLamports?: number;
  }) {
    if (seen.protect) this.hitProtect(ip, seen.vaults[0] ?? "", seen.protect.rentLamports);
    const n = seen.proposalCreates ?? 0;
    if (n > 0) {
      const signers = seen.proposalSigners ?? [];
      if (signers.length) {
        for (const signer of signers) {
          const vault = signer.split(":")[0] ?? "";
          this.hitProposal(vault, 1);
          this.hitProposalSigner(signer, 1);
        }
      } else {
        for (const vault of seen.vaults) this.hitProposal(vault, n);
      }
      // IP and global caps stop a many-vault rent drain even when each vault is under its own limit.
      this.hitProposalIp(ip, n);
      this.hitProposalGlobal(n);
    }
    this.hitRelay(ip, seen.vaults, seen.inits, seen.initLamports, true);
    const spend = seen.sponsorLamports ?? 0;
    if (spend > 0) this.hitSponsored(spend);
  }

  hitSponsored(lamports: number) {
    const t = this.now();
    this.sponsoredSpends = this.sponsoredSpends.filter((row) => row.t > t - 3_600_000);
    const spent = this.sponsoredSpends.reduce((sum, row) => sum + row.lamports, 0);
    if (spent + lamports > this.sponsoredLamportsPerHour) throw new RelayRefuse("sponsored SOL budget is spent");
    this.sponsoredSpends.push({ t, lamports });
  }

  /** Standard tier: one IP shares one daily sponsored count, even across fresh vaults. */
  hitIpDay(ip: string, limit: number | null) {
    if (limit == null) return;
    const day = new Date(this.now()).toISOString().slice(0, 10);
    const row = this.ipDay.get(ip);
    const count = row?.day === day ? row.count : 0;
    if (count >= limit) throw new RelayRefuse("too many sponsored transactions from this address today");
    this.ipDay.set(ip, { day, count: count + 1 });
  }

  hitHolder(ip: string) {
    const t = this.now();
    this.keep(this.holderGlobal, t, 60_000);
    if (this.holderGlobal.length >= this.holderGlobalPerMinute) throw new RelayRefuse("too many requests");
    const list = this.holderIpHits.get(ip) ?? [];
    this.keep(list, t, 60_000);
    if (list.length >= this.holderPerIpPerMinute) throw new RelayRefuse("too many requests");
    list.push(t);
    this.holderIpHits.set(ip, list);
    this.holderGlobal.push(t);
  }

  hitSimulate(ip: string) {
    const t = this.now();
    const list = this.simulateIpHits.get(ip) ?? [];
    this.keep(list, t, 60_000);
    if (list.length >= this.simulatePerIpPerMinute) throw new RelayRefuse("too many requests");
    list.push(t);
    this.simulateIpHits.set(ip, list);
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
    this.keep(this.rpcGlobal, t, 60_000);
    if (this.rpcGlobal.length + calls > this.rpcGlobalPerMinute) throw new RelayRefuse("too many requests");
    const list = this.ipHits.get(ip) ?? [];
    this.keep(list, t, 60_000);
    if (list.length + calls > this.perIpPerMinute) throw new RelayRefuse("too many requests");
    for (let i = 0; i < calls; i++) {
      list.push(t);
      this.rpcGlobal.push(t);
    }
    this.ipHits.set(ip, list);
  }

  /** Tag-11 proposal opens for one vault. */
  hitProposal(vault: string, count = 1) {
    if (!vault || count < 1) return;
    const t = this.now();
    const list = this.proposalVaultHits.get(vault) ?? [];
    this.keep(list, t, 3_600_000);
    if (list.length + count > this.proposalsPerVaultPerHour) throw new RelayRefuse("too many proposals for this vault");
    for (let i = 0; i < count; i++) list.push(t);
    this.proposalVaultHits.set(vault, list);
  }

  /** Proposal opens attributed to one member on one vault. */
  hitProposalSigner(signer: string, count = 1) {
    if (!signer || count < 1) return;
    const t = this.now();
    const list = this.proposalSignerHits.get(signer) ?? [];
    this.keep(list, t, 3_600_000);
    if (list.length + count > this.proposalsPerSignerPerHour) throw new RelayRefuse("too many proposals from this signer");
    for (let i = 0; i < count; i++) list.push(t);
    this.proposalSignerHits.set(signer, list);
  }

  /** Proposal opens from one client IP across every vault. */
  hitProposalIp(ip: string, count = 1) {
    if (!ip || count < 1) return;
    const t = this.now();
    const list = this.proposalIpHits.get(ip) ?? [];
    this.keep(list, t, 3_600_000);
    if (list.length + count > this.proposalsPerIpPerHour) throw new RelayRefuse("too many proposals from this address");
    for (let i = 0; i < count; i++) list.push(t);
    this.proposalIpHits.set(ip, list);
  }

  /** Process-wide proposal opens. Blocks a many-vault rent drain. */
  hitProposalGlobal(count = 1) {
    if (count < 1) return;
    const t = this.now();
    this.keep(this.proposalGlobalHits, t, 3_600_000);
    if (this.proposalGlobalHits.length + count > this.proposalsGlobalPerHour) {
      throw new RelayRefuse("too many proposals right now");
    }
    for (let i = 0; i < count; i++) this.proposalGlobalHits.push(t);
  }

  /** Starknet sponsor request: per IP and global per-minute caps. */
  hitStarknetSponsor(ip: string) {
    const t = this.now();
    this.keep(this.starknetGlobal, t, 60_000);
    if (this.starknetGlobal.length >= this.starknetGlobalPerMinute) throw new RelayRefuse("too many requests");
    const list = this.starknetIpHits.get(ip) ?? [];
    this.keep(list, t, 60_000);
    if (list.length >= this.starknetPerIpPerMinute) throw new RelayRefuse("too many requests from this address");
    list.push(t);
    this.starknetIpHits.set(ip, list);
    this.starknetGlobal.push(t);
  }

  /** Hourly STRK (fri) budget across all sponsored Starknet transactions. */
  hitStarknetFri(fri: bigint) {
    if (fri < 0n) throw new RelayRefuse("bad fee");
    const t = this.now();
    this.starknetFriSpends = this.starknetFriSpends.filter((row) => row.t > t - 3_600_000);
    let spent = 0n;
    for (const row of this.starknetFriSpends) spent += BigInt(row.fri);
    if (spent + fri > this.starknetFriPerHour) throw new RelayRefuse("sponsored STRK budget is spent");
    this.starknetFriSpends.push({ t, fri: fri.toString() });
  }

  /** One IP may only ask for this many sponsored Starknet deploys per UTC day. */
  hitStarknetDeployIp(ip: string) {
    const day = new Date(this.now()).toISOString().slice(0, 10);
    const row = this.starknetDeployIpDay.get(ip);
    const count = row?.day === day ? row.count : 0;
    if (count >= this.starknetDeploysPerIpPerDay) throw new RelayRefuse("too many sponsored deploys from this address today");
    this.starknetDeployIpDay.set(ip, { day, count: count + 1 });
  }

  private keep(list: number[], now: number, windowMs: number) {
    while (list.length && list[0] <= now - windowMs) list.shift();
  }
}
