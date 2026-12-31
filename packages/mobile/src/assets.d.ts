declare module "*.png" {
  const value: number;
  export default value;
}

declare module "*.webp" {
  const value: number;
  export default value;
}

declare module "*.ttf" {
  const value: number;
  export default value;
}

/** Set only by the extension's local test builds. */
declare const __PQ_XLAYER_TESTNET__: boolean | undefined;
