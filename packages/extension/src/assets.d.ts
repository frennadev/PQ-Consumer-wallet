// esbuild inlines PNGs as data URLs (build.mjs, loader ".png": "dataurl").
declare module "*.png" {
  const dataUrl: string;
  export default dataUrl;
}
