// The preview page, shared by the dev server (serve.mjs) and the static build (build.mjs).
export const page = (network = "SN_SEPOLIA") => `<!doctype html>
<html lang="en"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" />
<title>AetherBase (web preview${network === "SN_MAIN" ? ", mainnet" : ""})</title><link rel="stylesheet" href="fonts.css" /><link rel="stylesheet" href="styles.css" /><link rel="stylesheet" href="tokens-polish.css" />
<style>body.popup{margin:24px auto;box-shadow:0 0 0 1px rgb(127 127 127/.25),0 8px 30px rgb(0 0 0/.18);border-radius:16px;overflow:hidden}
.preview-note{font:12px system-ui;color:#8a5a00;background:#fff7e0;text-align:center;padding:6px}</style></head>
<body class="popup"><div class="preview-note">${network === "SN_MAIN" ? "<b>Starknet mainnet: real funds.</b> Web preview, less protected than the extension. Small amounts only; never the words of your main wallet." : "Dev preview in a web page, not the extension. Sepolia test words only."}</div>
<div id="app"></div><script type="module" src="main.js"></script></body></html>`;
export const html = page();
