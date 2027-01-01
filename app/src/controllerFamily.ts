export const families = ['Xbox 360', 'Xbox One', 'Xbox Series', 'DualShock 4', 'DualSense', 'Switch Pro', 'Generic'] as const;
export type Family = typeof families[number];

export function detectFamily(pad: { name: string; identity?: string | null }): Family {
  const model = pad.identity?.split('-').slice(1, 3).join(':');
  if (model === '045e:0000' || model === '045e:028e' || model === '045e:02a1' || /360/i.test(pad.name)) return 'Xbox 360';
  if (model === '045e:0b13' || model === '045e:0b12' || /xbox series/i.test(pad.name)) return 'Xbox Series';
  // Shared wired interface 02ff still has the Xbox One layout when the exact USB model is ambiguous.
  if (/^045e:(02d1|02dd|02e0|02ea|02fd|02ff|0b20)$/.test(model ?? '') || /xbox one/i.test(pad.name)) return 'Xbox One';
  if (/dualsense/i.test(pad.name)) return 'DualSense';
  if (/dualshock/i.test(pad.name)) return 'DualShock 4';
  if (/switch pro/i.test(pad.name)) return 'Switch Pro';
  return 'Generic';
}
