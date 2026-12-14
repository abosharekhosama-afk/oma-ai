import type { ExtractedProduct } from './product-values';

/**
 * Extraction quality gate (OMA-005).
 *
 * Live evidence: Starbucks "products" were mostly store locations with no
 * prices; IKEA extraction was Spanish/Colombia home content with no prices
 * for an Arabic fashion brand. Items are therefore classified before they
 * are presented as products, incomplete products are marked with the exact
 * missing fields, and a dominant activity-family mismatch between the brand
 * and the extracted catalog is surfaced instead of silently building a
 * strategy on foreign content.
 */

export type ProductMissingField = 'price' | 'currency' | 'category' | 'image';

export type ProductQuality = {
  classification: 'PRODUCT' | 'SERVICE' | 'STORE_LOCATION' | 'INCOMPLETE_PRODUCT';
  complete: boolean;
  missingFields: ProductMissingField[];
  reasons: string[];
};

const STORE_PATH =
  /\/(store-?locator|find-?a-?store|our-?stores?|stores?|store-?locations?|locations?|branch(es)?|branch-?locator|retail-?stores?|sucursales?|tiendas?|filialen?|magasins?)(\/|$|\?)/i;
const STORE_NAME =
  /\b(store|branch|location)\s*#?\s*\d+\b|^(store|branch)\s*[-–:]|فرع\s|\sفرع$|^فرع/i;
const ADDRESS_ATTR =
  /^(address|street|phone|telephone|opening_?hours|hours|geo|latitude|longitude|location|directions|العنوان|الهاتف|ساعات العمل|الموقع|الفرع)$/i;
const HOURS_TEXT =
  /\b(open|opening|closes?|hours)\b[^\n]{0,40}\b\d{1,2}(:\d{2})?\s*(am|pm)\b|ساعات العمل|مواعيد العمل|يفتح|يغلق|horario/i;

/** Stored junk prices ("0", "0.00") are missing prices, not priced products. */
export function hasUsablePrice(priceAmount: string | null | undefined): boolean {
  if (!priceAmount) return false;
  const value = Number(String(priceAmount).replace(/[^0-9.]/g, ''));
  return Number.isFinite(value) && value > 0;
}

function hasAddressSignal(product: ExtractedProduct): boolean {
  return (product.attributes ?? []).some((a) => ADDRESS_ATTR.test(a.label.trim()));
}

export function isStoreLocation(product: ExtractedProduct): boolean {
  if (product.kind !== 'PRODUCT') return false;
  // A priced item is a product even on a store page; locations have no price.
  if (hasUsablePrice(product.priceAmount)) return false;
  const url = product.sourceUrl ?? '';
  if (STORE_PATH.test(url)) return true;
  if (hasAddressSignal(product)) return true;
  if (STORE_NAME.test(product.name)) return true;
  // Opening-hours text on an unpriced item is a location signal even when the
  // extractor also assigned a category (e.g. "Stores").
  if (product.description && HOURS_TEXT.test(product.description)) {
    return true;
  }
  return false;
}

export function assessExtractedProduct(product: ExtractedProduct): ProductQuality {
  if (product.kind === 'SERVICE') {
    return { classification: 'SERVICE', complete: true, missingFields: [], reasons: [] };
  }
  if (isStoreLocation(product)) {
    return {
      classification: 'STORE_LOCATION',
      complete: false,
      missingFields: [],
      reasons: ['store_location_signals'],
    };
  }
  const missingFields: ProductMissingField[] = [];
  if (!hasUsablePrice(product.priceAmount)) missingFields.push('price');
  if (!product.priceCurrency) missingFields.push('currency');
  if (!product.category?.trim()) missingFields.push('category');
  if (!(product.media ?? []).some((m) => m.kind === 'IMAGE')) missingFields.push('image');
  return {
    classification: missingFields.length ? 'INCOMPLETE_PRODUCT' : 'PRODUCT',
    complete: missingFields.length === 0,
    missingFields,
    reasons: missingFields.map((f) => `missing_${f}`),
  };
}

/** Attribute persisted with incomplete products so every reader can mark them. */
export function qualityAttribute(quality: ProductQuality): { label: string; value: string } | null {
  if (quality.complete || quality.classification === 'STORE_LOCATION') return null;
  return { label: 'quality', value: `incomplete:${quality.missingFields.join(',')}` };
}

/** Accept-Language honoring the brand/tenant locale (Arabic-first by default). */
export function acceptLanguageForLocale(locale: string | null | undefined): string {
  const lang = (locale ?? 'ar').trim().toLowerCase().split(/[-_]/)[0];
  if (lang === 'en') return 'en,ar;q=0.8';
  if (lang === 'ar' || !lang) return 'ar,en;q=0.8';
  return `${lang},ar;q=0.8,en;q=0.7`;
}

/* ------------------------------------------------------------------------------------------ */
/* Activity-family mismatch                                                                    */
/* ------------------------------------------------------------------------------------------ */

export type ActivityFamily =
  'fashion' | 'home' | 'coffee_food' | 'beauty' | 'dental_health' | 'electronics' | 'sports';

// Keywords are matched against accent-folded text (sofá -> sofa, estantería ->
// estanteria), so Latin keywords are written without accents. Spanish home
// vocabulary covers the live IKEA/Colombia extraction for a fashion brand.
const FAMILY_KEYWORDS: Record<ActivityFamily, RegExp> = {
  fashion:
    /fashion|clothing|apparel|dress|shoes|ropa|vestido|zapatos|moda|أزياء|ملابس|فساتين|أحذية|متجر لينا/gi,
  home: /furniture|home|kitchen|sofa|wardrobe|أثاث|منزل|مطبخ|كنب|خزانة|hogar|muebles?|cocina|estanteria|armario|mesa|silla|cama|lampara|escritorio|comoda|bano|dormitorio|salon|almacenaje|decoracion|comedor/gi,
  coffee_food: /coffee|cafe|restaurant|bakery|restaurante|panaderia|قهوة|مقهى|مطعم|مخبز|مشروب/gi,
  beauty: /beauty|cosmetic|skincare|makeup|perfume|belleza|cosmetica|تجميل|عطور|مكياج|عناية/gi,
  dental_health: /dental|clinic|teeth|medical|clinica|أسنان|عيادة|طبي|تبييض/gi,
  electronics: /electronic|phone|laptop|gadget|electronica|telefono|إلكترون|هاتف|لابتوب/gi,
  sports: /sport|fitness|gym|football|deporte|رياضة|لياقة|كرة/gi,
};

function foldAccents(text: string): string {
  return text.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
}

export function activityFamilyOf(text: string | null | undefined): ActivityFamily | null {
  if (!text) return null;
  const folded = foldAccents(text);
  // Most keyword hits wins, so a description mentioning another family once
  // does not outvote the item's own category/name vocabulary.
  let best: ActivityFamily | null = null;
  let bestCount = 0;
  for (const [family, pattern] of Object.entries(FAMILY_KEYWORDS) as Array<
    [ActivityFamily, RegExp]
  >) {
    const count = folded.match(pattern)?.length ?? 0;
    if (count > bestCount) {
      bestCount = count;
      best = family;
    }
  }
  return best;
}

export type ActivityMismatch = {
  detected: boolean;
  brandFamily: ActivityFamily | null;
  extractedFamily: ActivityFamily | null;
  extractedShare: number;
};

/**
 * Mismatch when the brand's known family differs from the dominant extracted
 * family covering at least half of classifiable items. Conservative: unknown
 * brand family or a weak extracted signal never blocks.
 */
export function detectActivityMismatch(input: {
  brandText: string | null | undefined;
  extractedTexts: Array<string | null | undefined>;
}): ActivityMismatch {
  const brandFamily = activityFamilyOf(input.brandText);
  const counts = new Map<ActivityFamily, number>();
  let classifiable = 0;
  for (const text of input.extractedTexts) {
    const family = activityFamilyOf(text);
    if (!family) continue;
    classifiable += 1;
    counts.set(family, (counts.get(family) ?? 0) + 1);
  }
  let extractedFamily: ActivityFamily | null = null;
  let best = 0;
  for (const [family, count] of counts) {
    if (count > best) {
      best = count;
      extractedFamily = family;
    }
  }
  const extractedShare = classifiable ? best / classifiable : 0;
  return {
    detected: Boolean(
      brandFamily && extractedFamily && brandFamily !== extractedFamily && extractedShare >= 0.5,
    ),
    brandFamily,
    extractedFamily,
    extractedShare,
  };
}
