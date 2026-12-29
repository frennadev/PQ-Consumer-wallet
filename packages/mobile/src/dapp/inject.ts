import { WALLET_ICON } from "./icon";

/** Phantom-like Solana provider plus full Wallet Standard registration for in-app dapps. */
export function injectedProvider(address: string | null): string {
  const addr = address ? JSON.stringify(address) : "null";
  const icon = JSON.stringify(WALLET_ICON);
  return `
(function () {
  if (window.__aetherbase) return;
  window.__aetherbase = true;
  var pending = {};
  var seq = 1;
  var ACCOUNT_FEATURES = ["solana:signAndSendTransaction", "solana:signTransaction", "solana:signMessage", "solana:signAllTransactions"];
  var CHAINS = ["solana:mainnet", "solana:devnet"];
  var TX_VERSIONS = ["legacy", 0, 1];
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
  function b58decode(text) {
    var alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
    var out = [0];
    for (var i = 0; i < text.length; i++) {
      var val = alphabet.indexOf(text[i]);
      if (val < 0) throw new Error("base58");
      var carry = val;
      for (var j = 0; j < out.length; j++) {
        carry += out[j] * 58;
        out[j] = carry & 0xff;
        carry >>= 8;
      }
      while (carry) { out.push(carry & 0xff); carry >>= 8; }
    }
    for (var k = 0; text[k] === "1" && k < text.length - 1; k++) out.push(0);
    return Uint8Array.from(out.reverse());
  }
  function bytesOf(value) {
    if (!value) return new Uint8Array();
    if (value instanceof Uint8Array) return value;
    if (Array.isArray(value)) return Uint8Array.from(value);
    if (typeof value === "string") {
      try { return Uint8Array.from(atob(value), function (ch) { return ch.charCodeAt(0); }); } catch (e) { return new Uint8Array(); }
    }
    if (value.serialize) {
      var serialized = value.serialize();
      return bytesOf(serialized);
    }
    if (value.data) return bytesOf(value.data);
    return new Uint8Array();
  }
  function accountOf(addr) {
    if (!addr) return null;
    var publicKey = b58decode(addr);
    return {
      address: addr,
      publicKey: publicKey,
      chains: CHAINS,
      features: ACCOUNT_FEATURES
    };
  }
  var listeners = [];
  var currentAccount = accountOf(${addr});
  function emitChange() {
    var change = { accounts: currentAccount ? [currentAccount] : [] };
    listeners.forEach(function (listener) { try { listener(change); } catch (e) {} });
  }
  function setConnected(addr) {
    currentAccount = accountOf(addr);
    provider.publicKey = addr ? { toString: function () { return addr; }, toBytes: function () { return b58decode(addr); } } : null;
    provider.isConnected = !!addr;
    emitChange();
  }
  window.__aetherSetAddress = setConnected;
  var publicKey = ${addr} ? { toString: function () { return ${addr}; }, toBytes: function () { return b58decode(${addr}); } } : null;
  var provider = {
    isAetherbase: true,
    isPhantom: false,
    publicKey: publicKey,
    isConnected: !!publicKey,
    connect: function () {
      return send("connect").then(function (res) {
        setConnected(res.address);
        return { publicKey: provider.publicKey };
      });
    },
    disconnect: function () {
      return send("disconnect").then(function () {
        setConnected(null);
      });
    },
    signMessage: function (message) { return send("signMessage", { message: Array.from(bytesOf(message)) }); },
    signTransaction: function (tx) { return send("signTransaction", { transaction: Array.from(bytesOf(tx)) }); },
    signAllTransactions: function (txs) { return send("signAllTransactions", { transactions: (txs || []).map(function (tx) { return Array.from(bytesOf(tx)); }) }); },
    signAndSendTransaction: function (tx) { return send("signAndSendTransaction", { transaction: Array.from(bytesOf(tx)) }); },
    request: function (args) { return send(args.method, args.params); },
    on: function () {},
    off: function () {}
  };
  window.solana = provider;
  window.aetherbase = provider;
  var wallet = {
    version: "1.0.0",
    name: "Aetherbase",
    icon: ${icon},
    chains: CHAINS,
    get accounts() { return currentAccount ? [currentAccount] : []; },
    features: {
      "standard:connect": {
        version: "1.0.0",
        connect: function () {
          return provider.connect().then(function () {
            return { accounts: currentAccount ? [currentAccount] : [] };
          });
        }
      },
      "standard:disconnect": {
        version: "1.0.0",
        disconnect: function () { return provider.disconnect(); }
      },
      "standard:events": {
        version: "1.0.0",
        on: function (event, listener) {
          if (event !== "change" || typeof listener !== "function") return function () {};
          listeners.push(listener);
          return function () { listeners = listeners.filter(function (row) { return row !== listener; }); };
        }
      },
      "solana:signMessage": {
        version: "1.0.0",
        signMessage: function () {
          var inputs = Array.prototype.slice.call(arguments);
          return Promise.all(inputs.map(function (input) {
            return provider.signMessage(input.message).then(function (sig) {
              return { signature: bytesOf(sig), signedMessage: bytesOf(input.message) };
            });
          }));
        }
      },
      "solana:signTransaction": {
        version: "1.0.0",
        supportedTransactionVersions: TX_VERSIONS,
        signTransaction: function () {
          var inputs = Array.prototype.slice.call(arguments);
          return Promise.all(inputs.map(function (input) {
            return provider.signTransaction(input.transaction).then(function (signed) {
              return { signedTransaction: bytesOf(signed) };
            });
          }));
        }
      },
      "solana:signAllTransactions": {
        version: "1.0.0",
        supportedTransactionVersions: TX_VERSIONS,
        signAllTransactions: function () {
          var inputs = Array.prototype.slice.call(arguments);
          return provider.signAllTransactions(inputs.map(function (input) { return input.transaction; })).then(function (signed) {
            var rows = Array.isArray(signed) ? signed : [signed];
            return rows.map(function (row) { return { signedTransaction: bytesOf(row) }; });
          });
        }
      },
      "solana:signAndSendTransaction": {
        version: "1.0.0",
        supportedTransactionVersions: TX_VERSIONS,
        signAndSendTransaction: function () {
          var inputs = Array.prototype.slice.call(arguments);
          return Promise.all(inputs.map(function (input) {
            return provider.signAndSendTransaction(input.transaction).then(function (result) {
              var sig = result && result.signature ? result.signature : result;
              return { signature: typeof sig === "string" ? b58decode(sig) : bytesOf(sig) };
            });
          }));
        }
      }
    }
  };
  function registerWith(api) {
    try { if (api && typeof api.register === "function") api.register(wallet); } catch (e) {}
  }
  window.addEventListener("wallet-standard:app-ready", function (event) {
    registerWith(event.detail);
  });
  try {
    window.dispatchEvent(new CustomEvent("wallet-standard:register-wallet", { detail: registerWith, bubbles: false, cancelable: false, composed: false }));
  } catch (e) {}
  try {
    var nav = window.navigator;
    if (!nav.wallets) {
      var queued = [];
      var api = { register: function (next) { queued.push(next); } };
      Object.defineProperty(nav, "wallets", {
        configurable: true,
        value: {
          push: function (callback) {
            try { callback(api); } catch (e) {}
            return queued.length;
          },
          registered: queued
        }
      });
    }
    if (nav.wallets && typeof nav.wallets.push === "function") {
      nav.wallets.push(registerWith);
    }
  } catch (e) {}
})();
true;
`;
}
