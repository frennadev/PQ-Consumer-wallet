# X Layer post-quantum factory: mainnet deploy

This repository does not deploy to X Layer mainnet and does not spend real OKB.

## What is needed

- A deployer address on X Layer mainnet (chain 196).
- About **0.01 OKB** on that address. At the gas price checked on 31 Dec 2026 (about 0.02 gwei), deploying the factory used about 1.33 million gas on testnet, which is about 0.00003 OKB. 0.01 OKB leaves room if gas rises.
- The compiled factory bytecode in `release/xlayer-pq-artifacts.json`.

## Dry run

```sh
node scripts/compile-xlayer-pq.mjs
node scripts/deploy-xlayer-pq.mjs --network mainnet
```

The script refuses `--send` on mainnet. After a real deploy, put the factory address in `XLAYER_PQ_FACTORY_MAINNET`.

Each user upgrade then creates one account (about 2.38 million gas on the testnet run) and moves funds. A later post-quantum send used about 243,000 gas.
