import { usePreventScreenCapture } from "expo-screen-capture";

/**
 * While this is on screen, Android blocks screenshots and screen recording, and the
 * app switcher shows a blank card. Use it wherever recovery words or a key can be seen.
 */
export function NoScreenshots({ tag }: { tag: string }) {
  usePreventScreenCapture(tag);
  return null;
}
