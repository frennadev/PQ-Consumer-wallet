import type { TextStyle } from "react-native";

/**
 * Glass lattice, the same world as the extension (packages/extension/DESIGN.md).
 * Colours are that file's tokens, unchanged. Radii are its 8/14/16 steps scaled for a hand-held screen.
 * Violet means the quantum-safe key, focus or selection, and nothing else.
 */
export const colors = {
  ground: "#0b0c0e",
  surface: "#141518",
  raised: "#1c1e22",
  raisedHover: "#24262b",
  line: "#26282e",
  lineStrong: "#3a3d45",
  text: "#f2f3f5",
  soft: "#c9cbd1",
  muted: "#a5a8b0",
  subtle: "#8d9099",
  primaryBg: "#f2f3f5",
  primaryText: "#111216",
  violet: "#9b7bff",
  violetSoft: "rgba(155,123,255,0.12)",
  violetLine: "rgba(155,123,255,0.45)",
  focus: "#c4b3ff",
  success: "#86e8bd",
  successSoft: "rgba(134,232,189,0.1)",
  warning: "#ffc98a",
  warningSoft: "rgba(255,201,138,0.1)",
  danger: "#ff9bb3",
  dangerSoft: "rgba(255,155,179,0.1)",
  scrim: "rgba(5,6,8,0.72)",
} as const;

export const radius = { sm: 8, md: 14, lg: 20, xl: 24, sheet: 32 } as const;
export const gutter = 20;
export const control = 56;
/** Space a tab screen leaves at the bottom so its last row clears the dock. */
export const dockPad = 132;

export const fonts = {
  wide: "MonaWide",
  title: "MonaTitle",
  medium: "ManropeMedium",
  semi: "ManropeSemi",
  bold: "ManropeBold",
  mono: "PlexMono",
} as const;

const base: TextStyle = { includeFontPadding: false, color: colors.text };

/** The type ramp. Screens pick a role; they never set a size by hand. */
export const type = {
  balance: { ...base, fontFamily: fonts.wide, fontSize: 54, lineHeight: 62, letterSpacing: -2 },
  amount: { ...base, fontFamily: fonts.wide, fontSize: 64, lineHeight: 74, letterSpacing: -2.4 },
  display: { ...base, fontFamily: fonts.wide, fontSize: 38, lineHeight: 41, letterSpacing: -1.3 },
  result: { ...base, fontFamily: fonts.wide, fontSize: 30, lineHeight: 34, letterSpacing: -0.9 },
  figure: { ...base, fontFamily: fonts.wide, fontSize: 32, lineHeight: 38, letterSpacing: -1 },
  headline: { ...base, fontFamily: fonts.wide, fontSize: 21, lineHeight: 26, letterSpacing: -0.4 },
  title: { ...base, fontFamily: fonts.title, fontSize: 17, lineHeight: 22, letterSpacing: -0.2 },
  body: { ...base, fontFamily: fonts.medium, fontSize: 15, lineHeight: 23, color: colors.soft },
  row: { ...base, fontFamily: fonts.bold, fontSize: 15.5, lineHeight: 21 },
  button: { ...base, fontFamily: fonts.bold, fontSize: 16, lineHeight: 21 },
  label: { ...base, fontFamily: fonts.bold, fontSize: 13.5, lineHeight: 18 },
  small: { ...base, fontFamily: fonts.semi, fontSize: 13, lineHeight: 18, color: colors.muted },
  nav: { ...base, fontFamily: fonts.bold, fontSize: 11, lineHeight: 14 },
  mono: { ...base, fontFamily: fonts.mono, fontSize: 13.5, lineHeight: 21 },
  key: { ...base, fontFamily: fonts.title, fontSize: 27, lineHeight: 34 },
} satisfies Record<string, TextStyle>;

export type TypeRole = keyof typeof type;
