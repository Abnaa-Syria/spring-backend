/** Filter stages as the office names them (stage 0 = periodic maintenance kit, 4 = membrane). */
export const STAGE_NAMES: Record<number, string> = {
  0: 'صيانة دورية (Flow + Forway)',
  1: 'المرحلة الأولى',
  2: 'المرحلة الثانية',
  3: 'المرحلة الثالثة',
  4: 'الممبرين',
  5: 'بوست كربون',
  6: 'كالسيت',
  7: 'إنفراريد IR',
  8: 'المرحلة الثامنة',
};

export const stageName = (stage: number) => STAGE_NAMES[stage] ?? `المرحلة ${stage}`;
