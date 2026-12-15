const fs = require('fs');
const path = require('path');
const os = require('os');
const supabase = require('../config/supabase');

const DEFAULT_REPORT_PRICE = 2;
const REMOTE_BUCKET = 'reports';
const REMOTE_CONFIG_PATH = 'config/reportPricing.json';

const REPORT_TYPES = {
    call: {
        key: 'call',
        name: 'MTC Report',
        description: 'Standard / MTC call detail report generation'
    },
    voxera: {
        key: 'voxera',
        name: 'Voxera Report',
        description: 'Voxera CDR report parsing and buyer split'
    },
    dialcs: {
        key: 'dialcs',
        name: 'Dialcs Report',
        description: 'Dialcs CDR report divided by Target Name & Number'
    },
    rox: {
        key: 'rox',
        name: 'Rox Report',
        description: 'Rox CDR report conversion and buyer split'
    }
};

const PRIMARY_CONFIG_PATH = path.join(__dirname, '../config/reportPricing.json');
const FALLBACK_CONFIG_PATH = path.join(os.tmpdir(), 'reportPricing.json');

let configState = {
    defaultPrice: DEFAULT_REPORT_PRICE,
    customPrices: {}
};

function applyParsedConfig(parsed) {
    if (!parsed || typeof parsed !== 'object') return false;
    let changed = false;

    if (typeof parsed.defaultPrice === 'number' && !isNaN(parsed.defaultPrice) && parsed.defaultPrice >= 0) {
        configState.defaultPrice = parsed.defaultPrice;
        changed = true;
    }
    if (parsed.customPrices && typeof parsed.customPrices === 'object') {
        const cleaned = {};
        for (const [key, val] of Object.entries(parsed.customPrices)) {
            const normalizedKey = normalizeReportType(key);
            if (normalizedKey && typeof val === 'number' && !isNaN(val) && val >= 0) {
                cleaned[normalizedKey] = val;
            }
        }
        configState.customPrices = cleaned;
        changed = true;
    }
    return changed;
}

function loadLocalConfig() {
    try {
        let filePath = null;
        if (fs.existsSync(PRIMARY_CONFIG_PATH)) {
            filePath = PRIMARY_CONFIG_PATH;
        } else if (fs.existsSync(FALLBACK_CONFIG_PATH)) {
            filePath = FALLBACK_CONFIG_PATH;
        }

        if (filePath) {
            const raw = fs.readFileSync(filePath, 'utf8');
            const parsed = JSON.parse(raw);
            if (applyParsedConfig(parsed)) {
                console.log(`[ReportPricing] Loaded config from ${filePath}`);
            }
        }
    } catch (err) {
        console.warn('[ReportPricing] Failed to load local config file, using defaults:', err.message);
    }
}

function saveLocalConfig() {
    const payload = JSON.stringify(configState, null, 2);
    try {
        const configDir = path.dirname(PRIMARY_CONFIG_PATH);
        if (!fs.existsSync(configDir)) {
            fs.mkdirSync(configDir, { recursive: true });
        }
        fs.writeFileSync(PRIMARY_CONFIG_PATH, payload, 'utf8');
        return true;
    } catch (err) {
        console.warn(`[ReportPricing] Failed writing to primary config path (${PRIMARY_CONFIG_PATH}):`, err.message);
        try {
            fs.writeFileSync(FALLBACK_CONFIG_PATH, payload, 'utf8');
            return true;
        } catch (fallbackErr) {
            console.error('[ReportPricing] Failed writing to fallback config path:', fallbackErr.message);
            return false;
        }
    }
}

async function syncFromRemote() {
    if (!process.env.SUPABASE_KEY || !supabase?.storage) return false;
    try {
        const { data: signedData, error: signErr } = await supabase.storage
            .from(REMOTE_BUCKET)
            .createSignedUrl(REMOTE_CONFIG_PATH, 60);

        if (signErr || !signedData?.signedUrl) {
            return false;
        }

        const sep = signedData.signedUrl.includes('?') ? '&' : '?';
        const res = await fetch(`${signedData.signedUrl}${sep}_t=${Date.now()}`, {
            cache: 'no-store',
            headers: { 'Cache-Control': 'no-cache' }
        });
        if (!res.ok) {
            return false;
        }

        const parsed = await res.json();
        if (applyParsedConfig(parsed)) {
            saveLocalConfig();
            return true;
        }
        return false;
    } catch (err) {
        console.warn('[ReportPricing] Remote sync skipped/failed:', err.message);
        return false;
    }
}

async function saveRemoteConfig() {
    if (!process.env.SUPABASE_KEY || !supabase?.storage) return false;
    try {
        const payload = JSON.stringify(configState, null, 2);
        const { error } = await supabase.storage
            .from(REMOTE_BUCKET)
            .upload(REMOTE_CONFIG_PATH, Buffer.from(payload, 'utf8'), {
                contentType: 'application/json',
                cacheControl: '0',
                upsert: true
            });

        if (error) {
            console.warn('[ReportPricing] Remote save failed:', error.message);
            return false;
        }
        return true;
    } catch (err) {
        console.warn('[ReportPricing] Remote save exception:', err.message);
        return false;
    }
}

loadLocalConfig();

function normalizeReportType(reportType) {
    if (!reportType) return null;
    const key = String(reportType).trim().toLowerCase();
    if (key === 'mtc' || key === 'mct') return 'call';
    return REPORT_TYPES[key] ? key : null;
}

function getEffectiveReportPrice(reportType) {
    const normalizedKey = normalizeReportType(reportType);
    const defaultPrice = configState.defaultPrice;

    if (normalizedKey && typeof configState.customPrices[normalizedKey] === 'number' && configState.customPrices[normalizedKey] >= 0) {
        return {
            reportType: normalizedKey,
            cost: configState.customPrices[normalizedKey],
            defaultPrice,
            isCustom: true
        };
    }

    return {
        reportType: normalizedKey || 'default',
        cost: defaultPrice,
        defaultPrice,
        isCustom: false
    };
}

async function getEffectiveReportPriceAsync(reportType) {
    await syncFromRemote();
    return getEffectiveReportPrice(reportType);
}

function getReportPricingPayload() {
    const reports = Object.values(REPORT_TYPES).map((meta) => {
        const customPrice = typeof configState.customPrices[meta.key] === 'number'
            ? configState.customPrices[meta.key]
            : null;
        const effectivePrice = customPrice !== null ? customPrice : configState.defaultPrice;

        return {
            key: meta.key,
            name: meta.name,
            description: meta.description,
            defaultPrice: configState.defaultPrice,
            customPrice,
            effectivePrice,
            isCustom: customPrice !== null
        };
    });

    return {
        defaultPrice: configState.defaultPrice,
        customPrices: { ...configState.customPrices },
        reports,
        totalReports: reports.length,
        customCount: Object.keys(configState.customPrices).length
    };
}

async function getReportPricingPayloadAsync() {
    await syncFromRemote();
    return getReportPricingPayload();
}

function applyPricingUpdate({ defaultPrice, customPrices }) {
    if (typeof defaultPrice === 'number' && !isNaN(defaultPrice) && defaultPrice >= 0) {
        configState.defaultPrice = Number(defaultPrice.toFixed(4));
    }

    if (customPrices && typeof customPrices === 'object') {
        const cleanedCustom = {};
        for (const [key, val] of Object.entries(customPrices)) {
            const normalizedKey = normalizeReportType(key);
            if (normalizedKey && typeof val === 'number' && !isNaN(val) && val >= 0) {
                cleanedCustom[normalizedKey] = Number(val.toFixed(4));
            }
        }
        configState.customPrices = cleanedCustom;
    }

    saveLocalConfig();
}

function updateReportPricing(params) {
    applyPricingUpdate(params);
    return getReportPricingPayload();
}

async function updateReportPricingAsync(params) {
    applyPricingUpdate(params);
    await saveRemoteConfig();
    return getReportPricingPayload();
}

function resetReportPricing() {
    configState.defaultPrice = DEFAULT_REPORT_PRICE;
    configState.customPrices = {};
    saveLocalConfig();
    return getReportPricingPayload();
}

async function resetReportPricingAsync() {
    configState.defaultPrice = DEFAULT_REPORT_PRICE;
    configState.customPrices = {};
    saveLocalConfig();
    await saveRemoteConfig();
    return getReportPricingPayload();
}

module.exports = {
    DEFAULT_REPORT_PRICE,
    REPORT_TYPES,
    normalizeReportType,
    getEffectiveReportPrice,
    getEffectiveReportPriceAsync,
    getReportPricingPayload,
    getReportPricingPayloadAsync,
    updateReportPricing,
    updateReportPricingAsync,
    resetReportPricing,
    resetReportPricingAsync
};
