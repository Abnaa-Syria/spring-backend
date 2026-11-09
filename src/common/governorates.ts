/** Egypt's 27 governorates — the list every address form offers (delivery fees are set per governorate). */
export const EGYPT_GOVERNORATES = [
  'القاهرة', 'الجيزة', 'الإسكندرية', 'القليوبية', 'الشرقية', 'الدقهلية', 'الغربية', 'المنوفية', 'البحيرة',
  'كفر الشيخ', 'دمياط', 'بورسعيد', 'الإسماعيلية', 'السويس', 'الفيوم', 'بني سويف', 'المنيا', 'أسيوط',
  'سوهاج', 'قنا', 'الأقصر', 'أسوان', 'البحر الأحمر', 'الوادي الجديد', 'مطروح', 'شمال سيناء', 'جنوب سيناء',
] as const;

/** Loose Arabic normalisation: drops "محافظة", unifies alef/yaa/taa-marbuta forms and spaces. */
const norm = (s: string) =>
  s.replace(/محافظة/g, '').replace(/[إأآا]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/\s+/g, '').trim();

/** Maps free text ("محافظة الجيزة", "الاسكندرية", "Giza"…) to a governorate from the list, or null. */
export function matchGovernorate(text?: string | null): string | null {
  if (!text) return null;
  const n = norm(text);
  const en: Record<string, string> = {
    cairo: 'القاهرة', giza: 'الجيزة', alexandria: 'الإسكندرية', qalyubia: 'القليوبية', sharqia: 'الشرقية', dakahlia: 'الدقهلية',
    gharbia: 'الغربية', monufia: 'المنوفية', beheira: 'البحيرة', 'kafr el sheikh': 'كفر الشيخ', damietta: 'دمياط',
    'port said': 'بورسعيد', ismailia: 'الإسماعيلية', suez: 'السويس', faiyum: 'الفيوم', fayoum: 'الفيوم', 'beni suef': 'بني سويف',
    minya: 'المنيا', asyut: 'أسيوط', assiut: 'أسيوط', sohag: 'سوهاج', qena: 'قنا', luxor: 'الأقصر', aswan: 'أسوان',
    'red sea': 'البحر الأحمر', 'new valley': 'الوادي الجديد', matrouh: 'مطروح', 'north sinai': 'شمال سيناء', 'south sinai': 'جنوب سيناء',
  };
  const lower = text.toLowerCase().replace(/governorate/g, '').trim();
  for (const [k, v] of Object.entries(en)) if (lower.includes(k)) return v;
  return EGYPT_GOVERNORATES.find((g) => n.includes(norm(g)) || norm(g).includes(n)) ?? null;
}
