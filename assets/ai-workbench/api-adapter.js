// Deployment-owned HTML selects the adapter. URL, storage and API responses
// cannot switch environments or provide credentials to this module.
const cloudColorIds = ['MOCK-RED', 'MOCK-BLUE', 'MOCK-GRAY'];
const idPattern = /^[a-fA-F0-9-]{36}$/;

function validCloudJob(job, real = false) {
  return job && idPattern.test(job.id) && idPattern.test(job.requestId) && idPattern.test(job.uploadId)
    && (job.mode === 'mock' && cloudColorIds.includes(job.colorId) || real && job.mode === 'real' && /^GTPU-\d{4}$/.test(job.colorId))
    && (job.processingStage !== 'queued' || Number.isSafeInteger(job.queueAhead) && job.queueAhead >= 0)
    && ['processing', 'success', 'failed', 'unknown'].includes(job.status);
}

function validCloudSession(data) {
  if (data?.mode !== 'mock' || data.authenticated !== true) throw new Error('Cloud Mock Session 尚未確認，請由核准入口重新查詢。');
  if (data.selectedUploadId != null && !/^[a-fA-F0-9-]{36}$/.test(data.selectedUploadId)) throw new Error('Session 選照回應格式無法確認。');
  return data.selectedUploadId ?? null;
}

export function createApiAdapter(kind = 'local') {
  if (!['local', 'cloud-mock', 'cloud-browser'].includes(kind)) throw new Error('部署的 API adapter 設定無效。');
  const cloud = kind !== 'local', browser = kind === 'cloud-browser';
  return Object.freeze({
    kind, cloud, normalizeCatalog: normalizeRealCatalog, storageKey: cloud ? 'aks-cloud-mock-job-v1' : 'aks-local-job-v2',
    capabilities: Object.freeze({ feedback: !cloud || browser, timing: !cloud, legacyClaim: !cloud }),
    writeHeaders(token) {
      return { 'Content-Type': 'application/json', ...(!cloud ? { 'X-Local-Token': token } : {}) };
    },
    historyPath(uploadId) { return cloud ? '/api/jobs' : `/api/jobs?uploadId=${encodeURIComponent(uploadId)}`; },
    validateResponse(path, data, method) {
      if (!cloud) return;
      if (path === '/api/session') { validCloudSession(data); return; }
      if ((path === '/api/jobs' || path === '/api/jobs/active') && method === 'GET') {
        if (!Array.isArray(data?.jobs) || !data.jobs.every(job => validCloudJob(job, browser))) throw new Error('Cloud Mock 任務清單無法確認，請查詢原任務。');
      } else if (path === '/api/jobs' || /^\/api\/(?:jobs|submissions)\/[^/]+$/.test(path)) {
        if (!validCloudJob(data, browser) || path.startsWith('/api/submissions/') && data.requestId !== path.split('/')[3]
          || path.startsWith('/api/jobs/') && data.id !== path.split('/')[3]) throw new Error('Cloud Mock 任務回應無法確認，請查詢原任務。');
      }
      if (path === '/api/uploads' && method === 'GET' && !Array.isArray(data?.uploads)) throw new Error('照片清單回應無法確認。');
    },
    async initialize(request, colorQuery, { createSession = false, allowGuest = false, allowDefaultColor = false, loadPhotos } = {}) {
      if (!cloud) return request('/api/config' + (colorQuery.size ? '?' + colorQuery.toString() : ''));
      const choices = [...colorQuery.values()];
      const defaultEntry = browser && allowDefaultColor && colorQuery.size === 0;
      if (!defaultEntry && (colorQuery.size !== 1 || !colorQuery.has('color')
        || !(cloudColorIds.includes(choices[0]) || browser && /^GTPU-\d{4}$/.test(choices[0])))) throw new Error('請指定單一有效色號；Mock 僅接受 MOCK-RED、MOCK-BLUE 或 MOCK-GRAY。');
      let sessionData;
      try { sessionData = await request('/api/session', createSession ? { method: 'POST' } : {}); } catch(error) {
        if (createSession || !allowGuest || error.status !== 401) throw error;
        sessionData = await request('/api/session', { method: 'POST' });
      }
      const selectedUploadId = validCloudSession(sessionData);
      // Start independent, owner-scoped reads together only after authentication.
      const [runtime, data, photos] = await Promise.all([
        request('/api/config'), request('/api/colors'), loadPhotos?.({ selectedUploadId }),
      ]);
      if (browser && runtime?.mode === 'real') {
        if (typeof runtime.realEnabled !== 'boolean' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(runtime.serverTime || '')) throw new Error('Real 設定或指定色號無法確認。');
        const catalog = normalizeRealCatalog(data);
        const selectedColorId = defaultEntry ? catalog.colors[0].id : choices[0];
        if (!catalog.colors.some(color => color.id === selectedColorId)) throw new Error('指定色號不存在於目前色庫。');
        return { ...catalog, mode: 'real', realEnabled: runtime.realEnabled, manualStop: true, selectedUploadId, photos,
          selectedColorId, maxUploadBytes: 25 * 1024 * 1024,
          uploadCapabilities: { maxInputBytes: 25 * 1024 * 1024, maxPixels: 40_000_000, maxDimension: 16000 } };
      }
      if (runtime?.mode !== 'mock' || runtime.realEnabled !== false || typeof runtime.serverTime !== 'string'
        || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(runtime.serverTime)
        || !Number.isFinite(Date.parse(runtime.serverTime))) throw new Error('Cloud Mock 最小設定尚未確認，已停止初始化。');
      if (data?.mode !== 'mock' || !Array.isArray(data.colors) || data.colors.length !== 3
        || new Set(data.colors.map(color => color.id)).size !== 3
        || data.colors.some(color => !cloudColorIds.includes(color.id) || color.synthetic !== true)) throw new Error('Cloud Mock 合成色庫回應無法確認。');
      const selected = defaultEntry ? data.colors[0] : data.colors.find(color => color.id === choices[0]);
      if (!selected) throw new Error('指定色號不存在於目前色庫。');
      return { mode: 'mock', selectedUploadId, photos, selectedColorId: selected.id, maxUploadBytes: 25 * 1024 * 1024,
        uploadCapabilities: { maxInputBytes: 25 * 1024 * 1024, maxPixels: 40_000_000, maxDimension: 16000 },
        colors: data.colors.map(color => ({ id: color.id, name: color.name || color.id, synthetic: true, generationReady: true,
          series: 'Cloud Mock', material: '合成測試', referenceStatus: 'synthetic', imageUrl: null })) };
    },
  });
}

export function sameOriginApiPath(path) {
  if (typeof path !== 'string' || !(/^\/api\//.test(path) || path === '/healthz') || /[\\#\s]/.test(path)
    || path.startsWith('//') || path.includes('://')) throw new Error('API 路徑必須使用同源相對網址。');
  return path;
}

// Display labels never replace canonical IDs or server authorization.
export function jobLabel(job) {
  const date = typeof job.createdAt === 'string' && Number.isFinite(Date.parse(job.createdAt))
    ? new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date(job.createdAt)) : '時間未記錄';
  return `${date}｜${job.colorId || '色號未記錄'}${job.colorName ? ' ' + job.colorName : ''}｜${(job.id || '未記錄').slice(-4).toUpperCase()}`;
}
export function resultFilename(job) {
  if (typeof job.reviewFilename === 'string' && /^[0-9]{6}[1-9][0-9]*[A-Z]+[0-9]{4}(-[1-9][0-9]*)?\.png$/.test(job.reviewFilename)) return job.reviewFilename;
  return 'AKS-' + jobLabel(job).replace(/[\/:*?"<>|｜\s]/g, '-') + '-' + (job.id || 'unknown') + '.png';
}

// Asset readiness is independent of the global paid switch. Never accept a
// remote image URL or infer readiness from a URL, name, or selected color.
export function normalizeRealCatalog(data) {
  if (data?.mode !== 'real' || !Array.isArray(data.colors) || !data.colors.length || data.colors.length > 500
    || new Set(data.colors.map(color => color?.id)).size !== data.colors.length) throw new Error('Real 色庫回應無法確認。');
  const legacy = data.catalogVersion == null && data.colors.length === 1 && data.colors[0]?.id === 'GTPU-0001';
  // Catalog versions are opaque IDs, including pinned watermark subversions.
  // They are never used as an image URL or filesystem path.
  if (!legacy && (typeof data.catalogVersion !== 'string' || data.catalogVersion.length > 160
    || !/^[a-zA-Z0-9][a-zA-Z0-9._-]*(?:\/[a-zA-Z0-9][a-zA-Z0-9._-]*)*$/.test(data.catalogVersion))) throw new Error('Catalog 版本無法確認。');
  const colors = data.colors.map(color => {
    const status = color.referenceStatus ?? (legacy ? 'verified' : null);
    if (!/^GTPU-\d{4}$/.test(color.id) || color.synthetic !== false || typeof color.generationReady !== 'boolean'
      || !['verified', 'published-inactive', 'missing'].includes(status)
      || color.generationReady && status !== 'verified'
      || color.imageUrl !== null && color.imageUrl !== `/api/colors/${color.id}/reference`
      || color.generationReady && !color.imageUrl
      || (!legacy && (typeof color.name !== 'string' || !color.name.trim()))
      || typeof color.name === 'string' && color.name.length > 300) throw new Error('Real 素材版本無法確認。');
    for (const [key, suffix] of [['displayImageUrl','display'],['thumbnailUrl','thumbnail']]) {
      if (color[key] != null && color[key] !== `/api/colors/${color.id}/${suffix}`) throw new Error('展示圖片路徑無法確認。');
    }
    for (const key of ['displayName','titleEn','displaySeries']) if (color[key] != null && (typeof color[key] !== 'string' || color[key].length > 300)) throw new Error('展示資料無法確認。');
    return { ...color, name: color.name || color.id, referenceStatus: status };
  });
  return { colors, catalogVersion: data.catalogVersion ?? null, activeCatalogVersion: data.activeCatalogVersion ?? null };
}
