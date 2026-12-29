/** Phantom-like Solana provider plus a Wallet Standard stub, wired to the native approval sheet. */
export function injectedProvider(address: string | null): string {
  const addr = address ? JSON.stringify(address) : "null";
  return `
(function () {
  if (window.__aetherbase) return;
  window.__aetherbase = true;
  var pending = {};
  var seq = 1;
  function send(method, params) {
    return new Promise(function (resolve, reject) {
      var id = String(seq++);
      pending[id] = { resolve: resolve, reject: reject };
      window.ReactNativeWebView.postMessage(JSON.stringify({ id: id, method: method, params: params || {} }));
    });
  }
  window.__aetherReply = function (id, ok, value) {
    var row = pending[id];
    if (!row) return;
    delete pending[id];
    if (ok) row.resolve(value);
    else row.reject(new Error(value || "Rejected"));
  };
  var publicKey = ${addr} ? { toString: function () { return ${addr}; }, toBytes: function () { return []; } } : null;
  var provider = {
    isAetherbase: true,
    isPhantom: false,
    publicKey: publicKey,
    isConnected: !!publicKey,
    connect: function () { return send("connect").then(function (res) { provider.publicKey = { toString: function () { return res.address; }, toBytes: function () { return []; } }; provider.isConnected = true; return { publicKey: provider.publicKey }; }); },
    disconnect: function () { return send("disconnect"); },
    signMessage: function (message) { return send("signMessage", { message: Array.from(message) }); },
    signTransaction: function (tx) { return send("signTransaction", { transaction: tx }); },
    signAllTransactions: function (txs) { return send("signAllTransactions", { transactions: txs }); },
    signAndSendTransaction: function (tx) { return send("signAndSendTransaction", { transaction: tx }); },
    request: function (args) { return send(args.method, args.params); },
    on: function () {},
    off: function () {}
  };
  window.solana = provider;
  window.aetherbase = provider;
  var wallet = {
    name: "Aetherbase",
    version: "1.0.0",
    icon: "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>",
    chains: ["solana:mainnet"],
    features: {
      "standard:connect": { version: "1.0.0", connect: function () { return provider.connect().then(function () { return { accounts: [{ address: provider.publicKey.toString() }] }; }); } },
      "standard:disconnect": { version: "1.0.0", disconnect: function () { return provider.disconnect(); } },
      "solana:signMessage": { version: "1.0.0", signMessage: function (input) { return provider.signMessage(input.message).then(function (sig) { return [{ signature: sig, signedMessage: input.message }]; }); } },
      "solana:signTransaction": { version: "1.0.0", supportedTransactionVersions: ["legacy", 0], signTransaction: function (input) { return provider.signTransaction(input.transaction).then(function (signed) { return [{ signedTransaction: signed }]; }); } },
      "solana:signAndSendTransaction": { version: "1.0.0", supportedTransactionVersions: ["legacy", 0], signAndSendTransaction: function (input) { return provider.signAndSendTransaction(input.transaction).then(function (sig) { return [{ signature: sig }]; }); } }
    },
    accounts: publicKey ? [{ address: ${addr} }] : []
  };
  window.addEventListener("wallet-standard:app-ready", function (event) {
    try { event.detail.register(wallet); } catch (e) {}
  });
  window.dispatchEvent(new Event("wallet-standard:register-wallet"));
})();
true;
`;
}
