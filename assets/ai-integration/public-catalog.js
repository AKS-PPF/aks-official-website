// This Jekyll payload is public display data, never a source of paid readiness,
// Session identity or private image access. No network is needed to read it.
export function readPublicCatalog(document) {
  const payload = document.getElementById('ai-public-catalog');
  if (!payload) return [];
  let data;
  try { data = JSON.parse(payload.textContent); } catch { return []; }
  if (!Array.isArray(data?.colors) || data.colors.length > 500) return [];
  const seen = new Set();
  const text = value => typeof value === 'string' ? value.trim().slice(0, 300) : '';
  return data.colors.flatMap(color => {
    if (!/^GTPU-\d{4}$/.test(color?.id) || seen.has(color.id)) return [];
    seen.add(color.id);
    const path = typeof color.thumbnailUrl === 'string' && new RegExp(`^/assets/ai-color-thumbnails/${color.id}/[a-f0-9]{16}\\.webp$`).test(color.thumbnailUrl)
      ? color.thumbnailUrl : null;
    return [{
      id: color.id, name: text(color.name) || color.id,
      displayName: text(color.name) || color.id, titleEn: text(color.titleEn),
      series: text(color.series), displaySeries: text(color.series), material: text(color.material),
      synthetic: false, publicPreview: true, generationReady: false,
      referenceStatus: 'unconfirmed', imageUrl: null,
      // Static copies of the approved crop need neither a Session nor private
      // initialization. Keep this public path when API readiness arrives.
      publicThumbnailUrl: path, thumbnailUrl: path, displayImageUrl: null,
    }];
  });
}
