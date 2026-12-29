import Svg, { Circle, Path, Rect } from "react-native-svg";
import { colors } from "../theme";

type IconProps = { size?: number; color?: string };

export function EyeIcon({ size = 20, color = colors.muted, off = false }: IconProps & { off?: boolean }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path d="M2.5 12s3.5-6.5 9.5-6.5S21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" stroke={color} strokeWidth="1.7" />
      <Circle cx="12" cy="12" r="2.6" stroke={color} strokeWidth="1.7" />
      {off ? <Path d="M4 20 20 4" stroke={color} strokeWidth="1.7" strokeLinecap="round" /> : null}
    </Svg>
  );
}

export function ScanIcon({ size = 20, color = colors.text }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path d="M7 4H5a1 1 0 0 0-1 1v2M17 4h2a1 1 0 0 1 1 1v2M7 20H5a1 1 0 0 1-1-1v-2M17 20h2a1 1 0 0 0 1-1v-2" stroke={color} strokeWidth="1.7" strokeLinecap="round" />
      <Path d="M4 12h16" stroke={color} strokeWidth="1.7" strokeLinecap="round" />
    </Svg>
  );
}

export function PortfolioIcon({ size = 20, color = colors.muted }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Rect x="3.5" y="7" width="17" height="12.5" rx="2.2" stroke={color} strokeWidth="1.7" />
      <Path d="M8 7V5.8A1.8 1.8 0 0 1 9.8 4h4.4A1.8 1.8 0 0 1 16 5.8V7" stroke={color} strokeWidth="1.7" />
    </Svg>
  );
}

export function ActivityIcon({ size = 20, color = colors.muted }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path d="M5 7h14M5 12h14M5 17h9" stroke={color} strokeWidth="1.7" strokeLinecap="round" />
    </Svg>
  );
}

export function SettingsIcon({ size = 20, color = colors.muted }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Circle cx="12" cy="12" r="3" stroke={color} strokeWidth="1.7" />
      <Path d="M12 3.5v2.2M12 18.3v2.2M3.5 12h2.2M18.3 12h2.2M6 6l1.6 1.6M16.4 16.4 18 18M18 6l-1.6 1.6M7.6 16.4 6 18" stroke={color} strokeWidth="1.7" strokeLinecap="round" />
    </Svg>
  );
}

export function NetworkIcon({ size = 18, color = colors.focus }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Circle cx="12" cy="12" r="8" stroke={color} strokeWidth="1.7" />
      <Path d="M4 12h16M12 4c2.4 2.4 3.6 5.1 3.6 8S14.4 17.6 12 20c-2.4-2.4-3.6-5.1-3.6-8S9.6 6.4 12 4Z" stroke={color} strokeWidth="1.7" />
    </Svg>
  );
}

export function RelayIcon({ size = 18, color = colors.focus }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path d="M5 12h4l2-5 2 10 2-5h4" stroke={color} strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
    </Svg>
  );
}

export function ShieldIcon({ size = 18, color = colors.focus }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path d="M12 3.5 19 6.2v5.3c0 4.3-2.8 7.4-7 8.9-4.2-1.5-7-4.6-7-8.9V6.2L12 3.5Z" stroke={color} strokeWidth="1.7" strokeLinejoin="round" />
    </Svg>
  );
}

export function KeyIcon({ size = 18, color = colors.focus }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Circle cx="8.5" cy="12" r="3.2" stroke={color} strokeWidth="1.7" />
      <Path d="M11.5 12H20v2.4M16.5 12v2.4" stroke={color} strokeWidth="1.7" strokeLinecap="round" />
    </Svg>
  );
}

export function PhoneIcon({ size = 18, color = colors.focus }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Rect x="7" y="3.5" width="10" height="17" rx="2" stroke={color} strokeWidth="1.7" />
      <Path d="M10.5 18.2h3" stroke={color} strokeWidth="1.7" strokeLinecap="round" />
    </Svg>
  );
}

export function LockIcon({ size = 18, color = colors.focus }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Rect x="5.5" y="10.5" width="13" height="9" rx="2" stroke={color} strokeWidth="1.7" />
      <Path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5" stroke={color} strokeWidth="1.7" />
    </Svg>
  );
}

export function ClockIcon({ size = 18, color = colors.focus }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Circle cx="12" cy="12" r="8" stroke={color} strokeWidth="1.7" />
      <Path d="M12 8v4.2l2.6 1.6" stroke={color} strokeWidth="1.7" strokeLinecap="round" />
    </Svg>
  );
}

export function FingerprintIcon({ size = 18, color = colors.focus }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path d="M12 11.2c0 3.4-.4 5.4-1.6 7.3" stroke={color} strokeWidth="1.7" strokeLinecap="round" />
      <Path d="M8.2 18.8c.8-1.6 1.2-3.4 1.2-5.6a2.6 2.6 0 0 1 5.2 0c0 1.5-.1 2.8-.4 4" stroke={color} strokeWidth="1.7" strokeLinecap="round" />
      <Path d="M6.4 16.6c.4-1.4.6-2.8.6-4.4a5 5 0 0 1 10 0c0 .8 0 1.6-.1 2.3" stroke={color} strokeWidth="1.7" strokeLinecap="round" />
      <Path d="M5 13.2A7 7 0 0 1 12 5.8a7 7 0 0 1 7 7.4" stroke={color} strokeWidth="1.7" strokeLinecap="round" />
    </Svg>
  );
}

export function PencilIcon({ size = 18, color = colors.focus }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path d="M4.8 19.2 8 18.4 18.2 8.2a1.8 1.8 0 0 0 0-2.5l-.9-.9a1.8 1.8 0 0 0-2.5 0L4.6 15.9l-.8 3.3Z" stroke={color} strokeWidth="1.7" strokeLinejoin="round" />
      <Path d="M13.6 6.2 17.8 10.4" stroke={color} strokeWidth="1.7" />
    </Svg>
  );
}

export function BookIcon({ size = 18, color = colors.focus }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path d="M5 5.5h6.2A2.8 2.8 0 0 1 14 8.3V19a2.4 2.4 0 0 0-2.4-2.2H5V5.5Z" stroke={color} strokeWidth="1.7" strokeLinejoin="round" />
      <Path d="M19 5.5h-6.2A2.8 2.8 0 0 0 10 8.3V19a2.4 2.4 0 0 1 2.4-2.2H19V5.5Z" stroke={color} strokeWidth="1.7" strokeLinejoin="round" />
    </Svg>
  );
}

export function GlobeIcon({ size = 18, color = colors.focus }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Circle cx="12" cy="12" r="8" stroke={color} strokeWidth="1.7" />
      <Path d="M4 12h16M12 4c2.4 2.4 3.6 5.1 3.6 8S14.4 17.6 12 20c-2.4-2.4-3.6-5.1-3.6-8S9.6 6.4 12 4Z" stroke={color} strokeWidth="1.7" />
    </Svg>
  );
}

export function TrashIcon({ size = 18, color = colors.danger }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path d="M5 7.5h14M9.5 7.5V5.8A1.3 1.3 0 0 1 10.8 4.5h2.4A1.3 1.3 0 0 1 14.5 5.8v1.7M8 7.5l.7 11.2A1.5 1.5 0 0 0 10.2 20h3.6a1.5 1.5 0 0 0 1.5-1.3L16 7.5" stroke={color} strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
    </Svg>
  );
}

export function CopyIcon({ size = 18, color = colors.focus }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Rect x="8.5" y="8.5" width="10" height="10" rx="2" stroke={color} strokeWidth="1.7" />
      <Path d="M6.5 15.5H6A1.5 1.5 0 0 1 4.5 14V6A1.5 1.5 0 0 1 6 4.5h8A1.5 1.5 0 0 1 15.5 6v.5" stroke={color} strokeWidth="1.7" />
    </Svg>
  );
}

export function ExternalIcon({ size = 18, color = colors.focus }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path d="M14 5h5v5M19 5l-8 8" stroke={color} strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
      <Path d="M11 6.5H7A1.5 1.5 0 0 0 5.5 8v9A1.5 1.5 0 0 0 7 18.5h9A1.5 1.5 0 0 0 17.5 17v-4" stroke={color} strokeWidth="1.7" strokeLinecap="round" />
    </Svg>
  );
}

export function BackIcon({ size = 20, color = colors.text }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path d="M14.5 5.5 8 12l6.5 6.5" stroke={color} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </Svg>
  );
}

export function ReceiveIcon({ size = 20, color = colors.text }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path d="M12 4.5v11M7.5 11.5 12 16l4.5-4.5" stroke={color} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      <Path d="M5 19.5h14" stroke={color} strokeWidth="1.8" strokeLinecap="round" />
    </Svg>
  );
}

export function SendIcon({ size = 20, color = colors.text }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path d="M12 19.5v-11M7.5 12.5 12 8l4.5 4.5" stroke={color} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      <Path d="M5 4.5h14" stroke={color} strokeWidth="1.8" strokeLinecap="round" />
    </Svg>
  );
}

export function SwapIcon({ size = 20, color = colors.text }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path d="M7 7.5h11l-2.4-2.4M17 16.5H6l2.4 2.4" stroke={color} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </Svg>
  );
}

export function VaultIcon({ size = 20, color = colors.text }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Rect x="4.5" y="5.5" width="15" height="13" rx="2.2" stroke={color} strokeWidth="1.7" />
      <Circle cx="12" cy="12" r="2.4" stroke={color} strokeWidth="1.7" />
      <Path d="M12 14.4V16" stroke={color} strokeWidth="1.7" strokeLinecap="round" />
    </Svg>
  );
}

export function StarIcon({ size = 18, color = colors.focus, filled = false }: IconProps & { filled?: boolean }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M12 3.8 14.4 9l5.6.6-4.2 3.8 1.2 5.5L12 16.4 6.999 18.9l1.2-5.5L4 9.6 9.6 9 12 3.8Z"
        stroke={color}
        strokeWidth="1.7"
        strokeLinejoin="round"
        fill={filled ? color : "none"}
      />
    </Svg>
  );
}

export function ReloadIcon({ size = 18, color = colors.text }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path d="M19.5 12a7.5 7.5 0 1 1-2.1-5.2" stroke={color} strokeWidth="1.7" strokeLinecap="round" />
      <Path d="M19.5 5.5V9h-3.5" stroke={color} strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
    </Svg>
  );
}

export function StopIcon({ size = 18, color = colors.text }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Rect x="7" y="7" width="10" height="10" rx="1.6" stroke={color} strokeWidth="1.7" />
    </Svg>
  );
}

export function ForwardIcon({ size = 20, color = colors.text }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path d="M9.5 5.5 16 12l-6.5 6.5" stroke={color} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </Svg>
  );
}

export function ShareIcon({ size = 18, color = colors.text }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path d="M12 14.5V5.5M8.5 8.5 12 5l3.5 3.5" stroke={color} strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
      <Path d="M6 13.5v4A1.5 1.5 0 0 0 7.5 19h9a1.5 1.5 0 0 0 1.5-1.5v-4" stroke={color} strokeWidth="1.7" strokeLinecap="round" />
    </Svg>
  );
}

export function CheckIcon({ size = 16, color = colors.success }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path d="M5.5 12.5 10 17l8.5-9.5" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </Svg>
  );
}

export function MarketIcon({ size = 20, color = colors.muted }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path d="M4.5 16.5 9 11l3.2 3.2L19.5 7" stroke={color} strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
      <Path d="M14.5 7h5v5" stroke={color} strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
    </Svg>
  );
}

export function ExploreIcon({ size = 20, color = colors.muted }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Circle cx="12" cy="12" r="8" stroke={color} strokeWidth="1.7" />
      <Path d="M14.8 9.2 13 13l-3.8 1.8L11 11l3.8-1.8Z" stroke={color} strokeWidth="1.7" strokeLinejoin="round" />
    </Svg>
  );
}

export function LatticeHero({ size = 168 }: { size?: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 168 168" fill="none">
      <Rect x="8" y="8" width="152" height="152" rx="28" fill={colors.surface} stroke={colors.line} />
      <Path d="M28 108c22-36 44-36 56 0s34 36 56 0" stroke={colors.violet} strokeWidth="2" />
      <Path d="M28 84c22-28 44-28 56 0s34 28 56 0" stroke={colors.violetLine} strokeWidth="1.6" />
      <Path d="M84 36 118 56v40L84 116 50 96V56L84 36Z" stroke={colors.focus} strokeWidth="1.8" />
      <Path d="M84 52v44M66 62l36 20M102 62 66 82" stroke={colors.violet} strokeWidth="1.4" />
      <Circle cx="84" cy="74" r="5" fill={colors.violet} />
    </Svg>
  );
}
