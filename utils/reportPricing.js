const fs = require('fs');
const path = require('path');
const os = require('os');

const DEFAULT_REPORT_PRICE = 2;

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

function loadConfig() {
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
            if (parsed && typeof parsed === 'object') {
                if (typeof parsed.defaultPrice === 'number' && parsed.defaultPrice >= 0) {
                    configState.defaultPrice = parsed.defaultPrice;
                }
                if (parsed.customPrices && typeof parsed.customPrices === 'object') {
                    configState.customPrices = { ...parsed.customPrices };
                }
                console.log(`[ReportPricing] Loaded config from ${filePath}`);
            }
        }
    } catch (err) {
        console.warn('[ReportPricing] Failed to load config file, using defaults:', err.message);
    }
}

function saveConfig() {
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

loadConfig();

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

function updateReportPricing({ defaultPrice, customPrices }) {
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

    saveConfig();
    return getReportPricingPayload();
}

function resetReportPricing() {
    configState.defaultPrice = DEFAULT_REPORT_PRICE;
    configState.customPrices = {};
    saveConfig();
    return getReportPricingPayload();
}

module.exports = {
    DEFAULT_REPORT_PRICE,
    REPORT_TYPES,
    normalizeReportType,
    getEffectiveReportPrice,
    getReportPricingPayload,
    updateReportPricing,
    resetReportPricing
};
