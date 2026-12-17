// View of a Solana address. On Solana the address is the Ed25519 public key.

export const STORE_URL = "https://chromewebstore.google.com/detail/aetherbase/fpdpncdcckpddippjlpgdiefoojmfchf";
export const RELAYER_ORIGIN = "https://aether-relayer.onrender.com";
export const VAULT_PROGRAM_ID = "FUJPkFbRd9q3S95c6YW5aPNbad7N3a3QaMGF619Bs3tK";

const NIGHTS = [
  ["#0E1738", "#17224D"],
  ["#0A1C31", "#103452"],
  ["#160F34", "#26194E"],
  ["#0F1530", "#1E2547"],
  ["#0B1A2B", "#15304A"],
];

const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export const COPY = {
  empty: "Paste a Solana address.",
  invalid: "That is not a Solana address.",
  failed: "Could not read this address. Try again.",
  missing: "The exposure check is not available yet. Try again later.",
  limited: "Too many checks from here. Wait a minute and try again.",
  protect: "Import a Phantom or Solflare wallet, then one tap. The funds move into a vault that also needs a Falcon-512 signature. The network fee is paid by Aetherbase.",
  cta: "Protect it in Aetherbase",
};

export function nightOf(seed) {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  return NIGHTS[h % NIGHTS.length];
}

export function isSolanaAddress(input) {
  return BASE58.test(String(input ?? "").trim());
}

export function relayerOrigin(loc) {
  const host = loc.hostname;
  if (host !== "localhost" && host !== "127.0.0.1") return RELAYER_ORIGIN;
  let api = "";
  try { api = new URL(loc.href).searchParams.get("api") ?? ""; }
  catch { api = ""; }
  if (/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(api)) return api;
  return "http://127.0.0.1:10000";
}

export function resultUrl(origin, path, address) {
  const url = new URL(path || "/", origin);
  url.search = "";
  url.hash = "";
  url.searchParams.set("address", address);
  return url.toString();
}

export function formatDate(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
}

function plural(n, word) {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

/** "public for 2 years, 3 months", counted in UTC. */
export function agePhrase(iso, now, atLeast = false) {
  const from = new Date(iso);
  const current = new Date(now);
  if (Number.isNaN(from.getTime()) || Number.isNaN(current.getTime()) || current < from) return null;
  let years = current.getUTCFullYear() - from.getUTCFullYear();
  let months = current.getUTCMonth() - from.getUTCMonth();
  const days = current.getUTCDate() - from.getUTCDate();
  if (days < 0) months -= 1;
  if (months < 0) {
    years -= 1;
    months += 12;
  }
  const lead = atLeast ? "public for at least " : "public for ";
  const parts = [];
  if (years > 0) parts.push(plural(years, "year"));
  if (months > 0) parts.push(plural(months, "month"));
  if (parts.length) return lead + parts.join(", ");
  const wholeDays = Math.floor((current.getTime() - from.getTime()) / 86_400_000);
  if (wholeDays <= 0) return atLeast ? "public since at least today" : "public since today";
  return lead + plural(wholeDays, "day");
}

export function formatAmount(uiAmount) {
  const [whole, frac] = String(uiAmount).split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return frac ? `${grouped}.${frac}` : grouped;
}

export function formatUsd(value) {
  if (value == null || !Number.isFinite(value)) return null;
  if (value > 0 && value < 0.01) return "< $0.01";
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(value);
}

export function shortMint(mint) {
  if (!mint || mint.length <= 12) return mint || "";
  return `${mint.slice(0, 4)}…${mint.slice(-4)}`;
}

function groupedCount(n) {
  return formatAmount(String(n));
}

export function historyBody(history, now) {
  if (!history || (history.scanned === 0 && !history.capped)) {
    return "No on-chain transaction yet. The key becomes public the first time it is shared or used.";
  }
  const date = history.firstSeen ? formatDate(history.firstSeen) : null;
  const age = history.firstSeen ? agePhrase(history.firstSeen, now, history.capped) : null;
  if (history.capped) {
    const count = groupedCount(history.scanned || history.cap);
    if (date && age) {
      return `More than ${count} transactions. The oldest one this check reached is ${date}, so the key has been ${age}.`;
    }
    return `More than ${count} transactions. The cluster did not return a time for the oldest one this check reached.`;
  }
  if (date && age) return `First on-chain transaction: ${date}. ${age[0].toUpperCase()}${age.slice(1)}.`;
  return "The oldest transaction this check found has no time from the cluster.";
}

export function holdingsNotes(balances) {
  const notes = [];
  if (!balances || balances.prices !== "ok") {
    notes.push("Dollar prices are unavailable right now. Amounts are listed without a total.");
    if (balances?.tokensOmitted > 0) {
      notes.push(`${groupedCount(balances.tokensOmitted)} more token accounts have a balance and are not listed or priced.`);
    }
    return notes;
  }
  if (balances.sol?.usd == null && balances.sol?.lamports !== "0") {
    notes.push("SOL has no price, so it is not in the total.");
  }
  if (balances.unpriced === 1) notes.push("1 token has no price, so it is not in the total.");
  else if (balances.unpriced > 1) notes.push(`${groupedCount(balances.unpriced)} tokens have no price, so they are not in the total.`);
  if (balances.tokensOmitted === 1) notes.push("1 more token account has a balance and is not listed or priced.");
  else if (balances.tokensOmitted > 1) {
    notes.push(`${groupedCount(balances.tokensOmitted)} more token accounts have a balance and are not listed or priced.`);
  }
  return notes;
}

export function viewModel(report, now = Date.now()) {
  const vault = !!report.isVault;
  const pricesOk = report.balances?.prices === "ok";
  const total = pricesOk ? formatUsd(report.balances.usdTotal ?? 0) : null;
  const heroIsUsd = !!total && total.startsWith("$");
  return {
    address: report.address,
    lights: vault ? "two" : "one",
    chip: vault ? "Ed25519 + Falcon-512" : "Ed25519 public key",
    pricesOk,
    hero: heroIsUsd ? total.slice(1) : (total || formatAmount(report.balances?.sol?.uiAmount ?? "0")),
    heroUnit: heroIsUsd ? "USD" : (total ? "" : "SOL"),
    solLine: `${formatAmount(report.balances?.sol?.uiAmount ?? "0")} SOL`,
    publicKeyTitle: "Public key",
    publicKeyBody: "Your address is your public key. On Solana that key is the address, written in base58.",
    historyTitle: "How long it has been public",
    historyBody: historyBody(report.history, now),
    historySignature: report.history?.signature ?? null,
    holdingsTitle: "What sits behind it",
    total,
    notes: holdingsNotes(report.balances),
    sol: {
      label: "SOL",
      amount: formatAmount(report.balances?.sol?.uiAmount ?? "0"),
      usd: report.balances?.prices === "ok" ? formatUsd(report.balances.sol?.usd) : null,
    },
    tokens: (report.balances?.tokens ?? []).map((token) => ({
      label: token.symbol || shortMint(token.mint),
      mint: token.mint,
      program: token.program === "token-2022" ? "Token-2022" : "SPL",
      amount: formatAmount(token.uiAmount),
      usd: report.balances?.prices === "ok" ? formatUsd(token.usd) : null,
      priced: token.usd != null,
    })),
    vaultTitle: "Vault",
    vaultBody: vault
      ? "This address is an Aetherbase vault. Moving these funds already needs a Falcon-512 signature too."
      : "This address is not an Aetherbase vault. An Ed25519 signature is enough to move what sits here.",
    programId: report.programId || VAULT_PROGRAM_ID,
    showProgram: vault,
    cta: COPY.cta,
    protect: COPY.protect,
  };
}

function el(tag, attrs, children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value == null || value === false) continue;
    if (key === "class") node.className = value;
    else node.setAttribute(key, value);
  }
  for (const child of children || []) node.append(child);
  return node;
}

function text(tag, className, value) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.textContent = value;
  return node;
}

function svgEl(name, attrs) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", name);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  return node;
}

function ribbon(path, stroke, width, filter) {
  const line = svgEl("path", { d: path, stroke, "stroke-width": width, fill: "none" });
  if (filter) line.setAttribute("filter", filter);
  return line;
}

function skyArt(lights) {
  const svg = svgEl("svg", { class: "sky__art", viewBox: "0 0 356 212", preserveAspectRatio: "none", "aria-hidden": "true" });
  const defs = svgEl("defs", {});
  const grad = (id, stops) => {
    const node = svgEl("linearGradient", { id, x1: "0", x2: "1" });
    for (const stop of stops) node.append(svgEl("stop", stop));
    return node;
  };
  defs.append(grad("ribbon-a", [
    { offset: "0", "stop-color": "#5CF2B0", "stop-opacity": "0" },
    { offset: ".35", "stop-color": "#5CF2B0", "stop-opacity": ".55" },
    { offset: "1", "stop-color": "#5CF2B0", "stop-opacity": ".06" },
  ]));
  defs.append(grad("ribbon-b", [
    { offset: "0", "stop-color": "#9B7BFF", "stop-opacity": ".1" },
    { offset: ".6", "stop-color": "#9B7BFF", "stop-opacity": ".58" },
    { offset: "1", "stop-color": "#FF6FB5", "stop-opacity": ".1" },
  ]));
  const blur = svgEl("filter", { id: "ribbon-blur", x: "-20%", y: "-60%", width: "140%", height: "220%" });
  blur.append(svgEl("feGaussianBlur", { stdDeviation: "6" }));
  defs.append(blur);
  svg.append(defs);
  const stars = svgEl("g", { class: "sky__stars" });
  for (const [cx, cy, opacity] of [[30, 22, ".5"], [92, 48, ".35"], [168, 18, ".45"], [244, 36, ".3"], [318, 14, ".5"], [286, 64, ".3"]]) {
    stars.append(svgEl("circle", { cx, cy, r: ".9", fill: "#EAF0FF", opacity }));
  }
  svg.append(stars);
  const curveA = "M-20 120 C 60 40, 140 150, 220 70 S 340 60, 380 20";
  const groupA = svgEl("g", { class: "ribbon ribbon--a" });
  groupA.append(ribbon(curveA, "url(#ribbon-a)", "34", "url(#ribbon-blur)"));
  const hairA = ribbon(curveA, "#BFF8E0", "1.2");
  hairA.setAttribute("stroke-opacity", ".3");
  groupA.append(hairA);
  svg.append(groupA);
  if (lights === "two") {
    const curveB = "M-20 150 C 80 90, 150 170, 240 110 S 330 80, 380 70";
    const groupB = svgEl("g", { class: "ribbon ribbon--b" });
    groupB.append(ribbon(curveB, "url(#ribbon-b)", "26", "url(#ribbon-blur)"));
    const hairB = ribbon(curveB, "#D9CCFF", "1.2");
    hairB.setAttribute("stroke-opacity", ".32");
    groupB.append(hairB);
    svg.append(groupB);
  }
  return svg;
}

function lightBars(lights) {
  return el("span", { class: `bars bars--${lights}`, "aria-hidden": "true" }, [
    document.createElement("i"),
    document.createElement("i"),
  ]);
}

function row(label, sub, amount, usd, pricesOk) {
  const name = el("span", { class: "asset__name" }, [text("span", null, label)]);
  if (sub) name.append(text("small", null, sub));
  const figures = el("span", { class: "asset__fig" }, [text("b", "num", amount)]);
  if (pricesOk) figures.append(text("small", null, usd || "No price"));
  return el("li", { class: "asset" }, [name, figures]);
}

async function copyText(value) {
  try {
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    return false;
  }
}

function render(report, share) {
  const model = viewModel(report);
  const [nightA, nightB] = nightOf(model.address);
  const root = el("div", { class: "result-stack" });
  const sky = el("section", { class: `sky sky--${model.lights}`, style: `--night-a:${nightA};--night-b:${nightB}` }, [
    skyArt(model.lights),
  ]);
  const body = el("div", { class: "sky__body" }, [
    el("span", { class: `chip chip--${model.lights}` }, [lightBars(model.lights), text("span", null, model.chip)]),
    el("div", { class: "sky__balance" }, [
      text("b", model.hero.length > 12 ? "num is-sm" : "num", model.hero),
      text("span", null, model.heroUnit),
    ]),
    text("p", "sky__sol", model.solLine),
    text("code", "sky__addr", model.address),
  ]);
  sky.append(body);
  root.append(sky);

  root.append(card(model.publicKeyTitle, [text("p", null, model.publicKeyBody)]));
  const historyKids = [text("p", null, model.historyBody)];
  if (model.historySignature) {
    const details = el("details", null, [text("summary", null, "Oldest signature")]);
    details.append(text("code", "sig", model.historySignature));
    historyKids.push(details);
  }
  root.append(card(model.historyTitle, historyKids));

  const list = el("ul", { class: "assets" }, [
    row(model.sol.label, null, model.sol.amount, model.sol.usd, model.pricesOk),
    ...model.tokens.map((token) => row(token.label, token.program, token.amount, token.usd, model.pricesOk)),
  ]);
  const holdingKids = [];
  if (model.total) holdingKids.push(text("p", "total num", `Priced total ${model.total}`));
  holdingKids.push(list);
  for (const note of model.notes) holdingKids.push(text("p", "note", note));
  root.append(card(model.holdingsTitle, holdingKids));

  const vaultKids = [text("p", null, model.vaultBody)];
  if (model.showProgram) vaultKids.push(text("code", "sig", model.programId));
  root.append(card(model.vaultTitle, vaultKids));

  const cta = el("a", { class: "btn", href: STORE_URL, target: "_blank", rel: "noopener noreferrer" }, [COPY.cta]);
  root.append(el("section", { class: "cta" }, [cta, text("p", null, model.protect)]));

  const shareRow = el("div", { class: "share" }, [
    text("code", "share__url", share),
  ]);
  const copy = el("button", { type: "button", class: "btn btn--ghost" }, ["Copy link"]);
  copy.addEventListener("click", async () => {
    const ok = await copyText(share);
    copy.textContent = ok ? "Copied" : "Copy link";
    if (ok) copy.classList.add("is-copied");
    setTimeout(() => {
      copy.textContent = "Copy link";
      copy.classList.remove("is-copied");
    }, 1200);
  });
  shareRow.append(copy);
  root.append(card("Share this result", [
    text("p", null, "Anyone with this link sees the same check."),
    shareRow,
  ]));
  return root;
}

function card(title, children) {
  return el("section", { class: "card" }, [text("h2", null, title), ...children]);
}

function setError(node, message) {
  if (!message) {
    node.hidden = true;
    node.textContent = "";
    return;
  }
  node.hidden = false;
  node.textContent = message;
}

async function checkAddress(address, deps) {
  const origin = relayerOrigin(deps.location);
  const res = await fetch(`${origin}/exposure/${encodeURIComponent(address)}`, {
    signal: AbortSignal.timeout(35_000),
  });
  const body = await res.json().catch(() => ({}));
  if (res.status === 400) throw new Error(COPY.invalid);
  if (res.status === 429) throw new Error(COPY.limited);
  if (res.status === 404) throw new Error(COPY.missing);
  if (!res.ok || !body || body.publicKey?.onChain !== true) throw new Error(COPY.failed);
  return body;
}

export function mount(doc = document, loc = location) {
  const form = doc.getElementById("check");
  const input = doc.getElementById("address");
  const error = doc.getElementById("form-error");
  const result = doc.getElementById("result");
  const submit = form?.querySelector("button");
  if (!form || !input || !error || !result || !submit) return;

  async function run(address) {
    const trimmed = address.trim();
    if (!trimmed) {
      setError(error, COPY.empty);
      return;
    }
    if (!isSolanaAddress(trimmed)) {
      setError(error, COPY.invalid);
      return;
    }
    setError(error, "");
    submit.disabled = true;
    submit.textContent = "Checking";
    result.hidden = false;
    result.replaceChildren(text("p", "hint", "Reading the chain."));
    try {
      const report = await checkAddress(trimmed, { location: loc });
      const share = resultUrl(loc.origin, loc.pathname, report.address);
      const next = `${loc.pathname}?address=${encodeURIComponent(report.address)}`;
      if (loc.href !== new URL(next, loc.origin).href) history.replaceState(null, "", next);
      result.hidden = false;
      result.replaceChildren(render(report, share));
      doc.title = `Quantum exposure · ${shortMint(report.address)}`;
    } catch (err) {
      result.hidden = true;
      result.replaceChildren();
      setError(error, err instanceof Error && err.message ? err.message : COPY.failed);
    } finally {
      submit.disabled = false;
      submit.textContent = "Check";
    }
  }

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void run(input.value);
  });

  const initial = new URL(loc.href).searchParams.get("address");
  if (initial) {
    input.value = initial;
    void run(initial);
  }
}

if (typeof document !== "undefined") mount();
