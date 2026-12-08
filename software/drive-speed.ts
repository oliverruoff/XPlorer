export const driveSpeeds={
  slow:{maxDuty:90,pivotDuty:75},
  normal:{maxDuty:120,pivotDuty:90},
  fast:{maxDuty:150,pivotDuty:110}
} as const;

export type DriveSpeed=keyof typeof driveSpeeds;
export const driveSpeedOptions=['fast','normal','slow'] as const satisfies readonly DriveSpeed[];
export const defaultDriveSpeed:DriveSpeed='normal';
