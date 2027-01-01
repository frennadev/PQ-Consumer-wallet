// Lucide shapes (lucide.dev, ISC licence). The first block is the extension's own set, so both apps draw one family.
import type { ReactNode } from "react";
import Svg, { Circle, Line, Path, Rect } from "react-native-svg";
import { colors } from "../theme";

const nodes = {
  settings: (): ReactNode => [<Path key="0" d="M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915" />, <Circle key="1" cx="12" cy="12" r="3" />],
  lock: (): ReactNode => [<Rect key="0" width="18" height="11" x="3" y="11" rx="2" />, <Path key="1" d="M7 11V7a5 5 0 0 1 10 0v4" />],
  back: (): ReactNode => [<Path key="0" d="m12 19-7-7 7-7" />, <Path key="1" d="M19 12H5" />],
  send: (): ReactNode => [<Path key="0" d="M7 7h10v10" />, <Path key="1" d="M7 17 17 7" />],
  swap: (): ReactNode => [<Path key="0" d="M8 3 4 7l4 4" />, <Path key="1" d="M4 7h16" />, <Path key="2" d="m16 21 4-4-4-4" />, <Path key="3" d="M20 17H4" />],
  receive: (): ReactNode => [<Path key="0" d="M17 7 7 17" />, <Path key="1" d="M17 17H7V7" />],
  copy: (): ReactNode => [<Rect key="0" width="14" height="14" x="8" y="8" rx="2" />, <Path key="1" d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />],
  check: (): ReactNode => [<Path key="0" d="M20 6 9 17l-5-5" />],
  plus: (): ReactNode => [<Path key="0" d="M5 12h14" />, <Path key="1" d="M12 5v14" />],
  chevron: (): ReactNode => [<Path key="0" d="m6 9 6 6 6-6" />],
  shield: (): ReactNode => [<Path key="0" d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z" />],
  shieldCheck: (): ReactNode => [<Path key="0" d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z" />, <Path key="1" d="m9 12 2 2 4-4" />],
  alert: (): ReactNode => [<Path key="0" d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" />, <Path key="1" d="M12 9v4" />, <Path key="2" d="M12 17h.01" />],
  external: (): ReactNode => [<Path key="0" d="M15 3h6v6" />, <Path key="1" d="M10 14 21 3" />, <Path key="2" d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />],
  info: (): ReactNode => [<Circle key="0" cx="12" cy="12" r="10" />, <Line key="1" x1="12" x2="12" y1="8" y2="12" />, <Line key="2" x1="12" x2="12.01" y1="16" y2="16" />],
  key: (c: string): ReactNode => [<Path key="0" d="M2.586 17.414A2 2 0 0 0 2 18.828V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.172a2 2 0 0 0 1.414-.586l.814-.814a6.5 6.5 0 1 0-4-4z" />, <Circle key="1" cx="16.5" cy="7.5" r=".5" fill={c} />],
  rotate: (): ReactNode => [<Path key="0" d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />, <Path key="1" d="M3 3v5h5" />],
  x: (): ReactNode => [<Path key="0" d="M18 6 6 18" />, <Path key="1" d="m6 6 12 12" />],
  activity: (): ReactNode => [<Path key="0" d="M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2" />],
  history: (): ReactNode => [<Path key="0" d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />, <Path key="1" d="M3 3v5h5" />, <Path key="2" d="M12 7v5l4 2" />],
  stake: (): ReactNode => [<Path key="0" d="M7 20h10" />, <Path key="1" d="M10 20c5.5-2.5.8-6.4 3-10" />, <Path key="2" d="M9.5 9.4c1.1.8 1.8 2.2 2.3 3.7-2 .4-3.5.4-4.8-.3-1.2-.6-2.3-1.9-3-4.2 2.8-.5 4.4 0 5.5.8z" />, <Path key="3" d="M14.1 6a7 7 0 0 0-1.1 4c1.9-.1 3.3-.6 4.3-1.4 1-1 1.6-2.3 1.7-4.6-2.7.1-4 1-4.9 2z" />],
  plug: (): ReactNode => [<Path key="0" d="M12 22v-5" />, <Path key="1" d="M15 8V2" />, <Path key="2" d="M17 8a1 1 0 0 1 1 1v4a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V9a1 1 0 0 1 1-1z" />, <Path key="3" d="M9 8V2" />],
  chainAll: (): ReactNode => [<Path key="0" d="m12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z" />, <Path key="1" d="m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65" />, <Path key="2" d="m22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65" />],
  chainSolana: (): ReactNode => [<Path key="0" d="M7 5h13l-3 4H4z" />, <Path key="1" d="M4 10h13l3 4H7z" />, <Path key="2" d="M7 15h13l-3 4H4z" />],
  chainStarknet: (): ReactNode => [<Path key="0" d="M12 3 20 7.5v9L12 21 4 16.5v-9z" />, <Path key="1" d="M12 3v18" />, <Path key="2" d="M4 7.5 20 16.5" />, <Path key="3" d="M20 7.5 4 16.5" />],
  chainEthereum: (): ReactNode => [<Path key="0" d="M12 2.5 5.5 12.2 12 16l6.5-3.8z" />, <Path key="1" d="M5.5 15.6 12 21.5l6.5-5.9" />],
  chainBase: (): ReactNode => [<Circle key="0" cx="12" cy="12" r="9" />, <Path key="1" d="M3 12h11" />],
  chainXLayer: (): ReactNode => [<Rect key="0" x="4" y="4" width="16" height="16" rx="3" />, <Path key="1" d="M8 12h8" />, <Path key="2" d="M12 8v8" />],
  simOk: (): ReactNode => [<Circle key="0" cx="12" cy="12" r="10" />, <Path key="1" d="m9 12 2 2 4-4" />],
  simFailed: (): ReactNode => [<Circle key="0" cx="12" cy="12" r="10" />, <Path key="1" d="m15 9-6 6" />, <Path key="2" d="m9 9 6 6" />],
  simUnknown: (): ReactNode => [<Circle key="0" cx="12" cy="12" r="10" />, <Path key="1" d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" />, <Path key="2" d="M12 17h.01" />],
  chevronRight: (): ReactNode => [<Path key="0" d="m9 18 6-6-6-6" />],
  home: (): ReactNode => [<Path key="0" d="M3 10a2 2 0 0 1 .709-1.528l7-6a2 2 0 0 1 2.582 0l7 6A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />, <Path key="1" d="M9 21v-7a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v7" />],
  market: (): ReactNode => [<Path key="0" d="M16 7h6v6" />, <Path key="1" d="m22 7-8.5 8.5-5-5L2 17" />],
  explore: (): ReactNode => [<Circle key="0" cx="12" cy="12" r="10" />, <Path key="1" d="m16.24 7.76-1.804 5.411a2 2 0 0 1-1.265 1.265L7.76 16.24l1.804-5.411a2 2 0 0 1 1.265-1.265z" />],
  search: (): ReactNode => [<Path key="0" d="m21 21-4.34-4.34" />, <Circle key="1" cx="11" cy="11" r="8" />],
  scan: (): ReactNode => [<Path key="0" d="M3 7V5a2 2 0 0 1 2-2h2" />, <Path key="1" d="M17 3h2a2 2 0 0 1 2 2v2" />, <Path key="2" d="M21 17v2a2 2 0 0 1-2 2h-2" />, <Path key="3" d="M7 21H5a2 2 0 0 1-2-2v-2" />, <Path key="4" d="M7 12h10" />],
  eye: (): ReactNode => [<Path key="0" d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0" />, <Circle key="1" cx="12" cy="12" r="3" />],
  eyeOff: (): ReactNode => [<Path key="0" d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49" />, <Path key="1" d="M14.084 14.158a3 3 0 0 1-4.242-4.242" />, <Path key="2" d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143" />, <Path key="3" d="m2 2 20 20" />],
  backspace: (): ReactNode => [<Path key="0" d="M10 5a2 2 0 0 0-1.344.519l-6.328 5.74a1 1 0 0 0 0 1.481l6.328 5.741A2 2 0 0 0 10 19h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2z" />, <Path key="1" d="m12 9 6 6" />, <Path key="2" d="m18 9-6 6" />],
  star: (): ReactNode => [<Path key="0" d="M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z" />],
  clock: (): ReactNode => [<Circle key="0" cx="12" cy="12" r="10" />, <Path key="1" d="M12 6v6l4 2" />],
  fingerprint: (): ReactNode => [<Path key="0" d="M12 10a2 2 0 0 0-2 2c0 1.02-.1 2.51-.26 4" />, <Path key="1" d="M14 13.12c0 2.38 0 6.38-1 8.88" />, <Path key="2" d="M17.29 21.02c.12-.6.43-2.3.5-3.02" />, <Path key="3" d="M2 12a10 10 0 0 1 18-6" />, <Path key="4" d="M2 16h.01" />, <Path key="5" d="M21.8 16c.2-2 .131-5.354 0-6" />, <Path key="6" d="M5 19.5C5.5 18 6 15 6 12a6 6 0 0 1 .34-2" />, <Path key="7" d="M8.65 22c.21-.66.45-1.32.57-2" />, <Path key="8" d="M9 6.8a6 6 0 0 1 9 5.2v2" />],
  pencil: (): ReactNode => [<Path key="0" d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z" />, <Path key="1" d="m15 5 4 4" />],
  book: (): ReactNode => [<Path key="0" d="M12 7v14" />, <Path key="1" d="M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z" />],
  globe: (): ReactNode => [<Circle key="0" cx="12" cy="12" r="10" />, <Path key="1" d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20" />, <Path key="2" d="M2 12h20" />],
  trash: (): ReactNode => [<Path key="0" d="M3 6h18" />, <Path key="1" d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />, <Path key="2" d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />, <Path key="3" d="M10 11v6" />, <Path key="4" d="M14 11v6" />],
  share: (): ReactNode => [<Path key="0" d="M12 2v13" />, <Path key="1" d="m16 6-4-4-4 4" />, <Path key="2" d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8" />],
  phone: (): ReactNode => [<Rect key="0" x="5" y="2" width="14" height="20" rx="2" />, <Path key="1" d="M12 18h.01" />],
  filter: (): ReactNode => [<Path key="0" d="M3 6h18" />, <Path key="1" d="M7 12h10" />, <Path key="2" d="M10 18h4" />],
  wallet: (): ReactNode => [<Path key="0" d="M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1" />, <Path key="1" d="M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4" />],
  forward: (): ReactNode => [<Path key="0" d="M5 12h14" />, <Path key="1" d="m12 5 7 7-7 7" />],
  more: (): ReactNode => [<Circle key="0" cx="12" cy="12" r="1" />, <Circle key="1" cx="19" cy="12" r="1" />, <Circle key="2" cx="5" cy="12" r="1" />],
  users: (): ReactNode => [<Path key="0" d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />, <Circle key="1" cx="9" cy="7" r="4" />, <Path key="2" d="M22 21v-2a4 4 0 0 0-3-3.87" />, <Path key="3" d="M16 3.13a4 4 0 0 1 0 7.75" />],
  download: (): ReactNode => [<Path key="0" d="M12 15V3" />, <Path key="1" d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />, <Path key="2" d="m7 10 5 5 5-5" />],
};

export type IconName = keyof typeof nodes;

/** Decorative; the control around it carries the label. `solid` fills the shape, for a selected star or tab. */
export function Icon({ name, size = 22, color = colors.text, solid, weight = 2 }: { name: IconName; size?: number; color?: string; solid?: boolean; weight?: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill={solid ? color : "none"} stroke={color} strokeWidth={weight} strokeLinecap="round" strokeLinejoin="round">
      {nodes[name](color)}
    </Svg>
  );
}
