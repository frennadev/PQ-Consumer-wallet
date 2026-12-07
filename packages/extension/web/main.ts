// DEV PREVIEW entry: chrome.* stand-in first, then the real background and the real popup.
// ES modules evaluate in import order, so the shim exists before background code touches chrome.
import "./chrome-shim.js";
import "../src/background/index.js";
import "../src/ui/popup.js";
