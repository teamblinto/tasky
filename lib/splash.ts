// iOS launch screens. Android builds one from the manifest; iOS shows a
// blank screen unless an image matches the device exactly. The images are
// drawn by scripts/pwa-assets.ts and linked in app/layout.tsx.

/** Portrait CSS width × height @ pixel ratio, and the devices with that screen. */
const SCREENS: [w: number, h: number, ratio: number][] = [
  [375, 667, 2], // iPhone SE 2–3, 8
  [375, 812, 3], // iPhone X, 11 Pro, 12–13 mini
  [390, 844, 3], // iPhone 12–14, 16e
  [393, 852, 3], // iPhone 14 Pro, 15, 16
  [402, 874, 3], // iPhone 16 Pro, 17, 17 Pro
  [414, 896, 2], // iPhone XR, 11
  [414, 896, 3], // iPhone XS Max, 11 Pro Max
  [420, 912, 3], // iPhone Air
  [428, 926, 3], // iPhone 12–13 Pro Max, 14 Plus
  [430, 932, 3], // iPhone 14 Pro Max, 15–16 Plus
  [440, 956, 3], // iPhone 16–17 Pro Max
  [744, 1133, 2], // iPad mini 6–7
  [768, 1024, 2], // iPad 9.7"
  [810, 1080, 2], // iPad 10.2"
  [820, 1180, 2], // iPad 10–11, Air 10.9" and 11"
  [834, 1194, 2], // iPad Pro 11"
  [834, 1210, 2], // iPad Pro 11" (M4)
  [1024, 1366, 2], // iPad Pro and Air 12.9–13"
  [1032, 1376, 2], // iPad Pro 13" (M4)
];

export const SPLASHES = SCREENS.map(([w, h, ratio]) => ({
  url: `/assets/splash-${w * ratio}x${h * ratio}.png`,
  width: w * ratio,
  height: h * ratio,
  media: `(device-width: ${w}px) and (device-height: ${h}px) and (-webkit-device-pixel-ratio: ${ratio}) and (orientation: portrait)`,
}));
