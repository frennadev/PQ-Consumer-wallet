import type { ReactNode } from "react";
import { Text, type StyleProp, type TextProps, type TextStyle } from "react-native";
import { type, type TypeRole } from "../theme";

/** Text in one of the ramp's roles. Follows the phone's font size up to 1.3x so money never clips. */
export function T({ v = "body", c, center, style, children, ...rest }: Omit<TextProps, "style"> & { v?: TypeRole; c?: string; center?: boolean; style?: StyleProp<TextStyle>; children?: ReactNode }) {
  return (
    <Text maxFontSizeMultiplier={1.3} {...rest} style={[type[v], c ? { color: c } : null, center ? { textAlign: "center" } : null, style]}>
      {children}
    </Text>
  );
}
