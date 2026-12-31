// esbuild inlines PNGs as data URLs (build.mjs, loader ".png": "dataurl").
declare module "*.png" {
  const dataUrl: string;
  export default dataUrl;
}

declare const __PQ_XLAYER_TESTNET__: boolean | undefined;
