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
