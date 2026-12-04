/** CDN variants supplied for one image, in platform order, without rewriting signed URLs. */
export function imageVariants(value: unknown, preferThumbnails = false): string[] {
  const collect = (v: unknown, depth: number): string[] => {
    if (depth === 0) return [];
    if (typeof v === 'string') return /^https?:\/\//.test(v) ? [v] : [];
    if (Array.isArray(v)) return v.flatMap(item => collect(item, depth - 1));
    if (!v || typeof v !== 'object') return [];
    const image = v as Record<string, unknown>;
    const keys = preferThumbnails ? ['thumb_urls', 'urls', 'url'] : ['urls', 'thumb_urls', 'url'];
    return keys.flatMap(key => collect(image[key], depth - 1));
  };
  return [...new Set(collect(value, 5))];
}

/** Match by the stored image URL so reordered galleries still use the correct photo. */
export function productImageVariants(raw?: Record<string, unknown> | null): Map<string, string[]> {
  const variants = new Map<string, string[]>();
  if (!raw) return variants;
  const photos = [
    ...(Array.isArray(raw.main_images) ? raw.main_images : []),
    ...(Array.isArray(raw.images) ? raw.images : []),
    raw.main_image, raw.product_image, raw.image,
  ];
  for (const photo of photos) {
    const sources = imageVariants(photo);
    if (sources.length < 2) continue;
    for (const url of sources) variants.set(url, sources);
  }
  return variants;
}
