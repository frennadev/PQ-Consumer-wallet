// Add any ERC-20 by address. The swap screen is in swap.tsx.
import { useEffect, useState } from "preact/hooks";
import { rpc } from "./rpc.js";
import { Btn, Err, Field, Header } from "./components.js";
import { formatUnits, isAddress } from "../shared/format.js";
import type { AccountView, TokenBalance, TokenInfo } from "../shared/types.js";

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
export function AddToken({ account, onBack }: { account: AccountView; onBack: () => void }) {
  const [address, setAddress] = useState("");
  const [found, setFound] = useState<TokenBalance | null>(null);
  const [saved, setSaved] = useState<TokenInfo[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const load = () => { rpc<TokenInfo[]>("customTokens", { id: account.id }).then(setSaved).catch(() => {}); };
  useEffect(() => { load(); }, [account.id]);

  const lookup = async () => {
    setErr(null); setNote(null); setFound(null);
    try { setFound(await rpc<TokenBalance>("lookupToken", { id: account.id, address: address.trim() })); }
    catch (e) { setErr(errMsg(e)); }
  };
  const add = async () => {
    setErr(null);
    try {
      const row = await rpc<TokenBalance>("addToken", { id: account.id, address: address.trim() });
      setNote(`${row.symbol} added. It stays in the list even at a zero balance.`);
      setFound(row);
      load();
    } catch (e) { setErr(errMsg(e)); }
  };

  return (
    <main>
      <Header title="Add a token" onBack={onBack} />
      <section class="stack">
        <p class="lede">Any Starknet token. The wallet reads its name, symbol and decimals from the contract, then its balance.</p>
        <Field label="Token contract address">
          <input class="input--mono" spellcheck={false} placeholder="0x…" value={address} onInput={(e) => { setAddress((e.target as HTMLInputElement).value); setFound(null); setNote(null); }} />
        </Field>
        {!found && <Err msg={err} />}
        <Btn disabled={!isAddress(address)} onClick={lookup}>Look up</Btn>
        {found && (
          <div class="summary">
            <b class="summary__amount num">{formatUnits(found.balance, found.decimals, 4)} <span>{found.symbol}</span></b>
            <dl class="summary__rows">
              <dt>Name</dt><dd>{found.name || found.symbol}</dd>
              <dt>Decimals</dt><dd class="num">{found.decimals}</dd>
            </dl>
          </div>
        )}
        {found?.builtin && <p class="notice">{found.symbol} is already listed on the home screen.</p>}
        {found && <Err msg={err} />}
        {found && !found.builtin && <Btn onClick={add}>Add {found.symbol}</Btn>}
        {note && <div class="set-note" role="status">{note}</div>}
      </section>
      {saved.length > 0 && (
        <section class="stack">
          <h2>Added tokens</h2>
          <ul class="assets" aria-label="Added tokens">
            {saved.map((t) => (
              <li class="asset" key={t.token}>
                <span class="asset__name">{t.symbol}<small>{t.name || t.token.slice(0, 10)}</small></span>
                <button type="button" class="set-pill" onClick={async () => { try { await rpc("removeToken", { id: account.id, token: t.token }); setNote(null); load(); } catch (e) { setErr(errMsg(e)); } }}>Remove</button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}
