const db = require("../config/database");

let cachedMaintenanceState = false;
let cachedMaintenanceMessage = "We are performing scheduled maintenance. Please check back shortly.";
let cacheExpiresAt = 0;
let settingsReadWarningShown = false;

const CACHE_TTL_MS = 5000;

function escapeHtml(value) {
    return String(value || "").replace(/[&<>"']/g, (character) => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;"
    })[character]);
}

function invalidateMaintenanceCache() {
    cacheExpiresAt = 0;
}

async function readMaintenanceState() {
    const now = Date.now();

    if (now < cacheExpiresAt) {
        return cachedMaintenanceState;
    }

    try {
        const [rows] = await db.execute(
            `SELECT settings_json
             FROM admin_application_settings
             WHERE id = 1
             LIMIT 1`
        );

        let settings = rows.length ? rows[0].settings_json : {};

        if (Buffer.isBuffer(settings)) {
            settings = settings.toString("utf8");
        }

        if (typeof settings === "string") {
            settings = JSON.parse(settings);
        }

        const systemSettings =
            settings &&
            typeof settings === "object" &&
            settings.system &&
            typeof settings.system === "object"
                ? settings.system
                : {};

        cachedMaintenanceState = systemSettings.maintenanceEnabled === true;
        cachedMaintenanceMessage = typeof systemSettings.maintenanceMessage === "string" && systemSettings.maintenanceMessage.trim()
            ? systemSettings.maintenanceMessage.trim().slice(0, 1000)
            : "We are performing scheduled maintenance. Please check back shortly.";
        cacheExpiresAt = now + CACHE_TTL_MS;
        settingsReadWarningShown = false;

        return cachedMaintenanceState;
    } catch (error) {
        if (!settingsReadWarningShown) {
            console.warn(
                "Maintenance mode settings could not be read. Requests will continue normally:",
                error.message
            );
            settingsReadWarningShown = true;
        }

        cachedMaintenanceState = false;
        cachedMaintenanceMessage = "We are performing scheduled maintenance. Please check back shortly.";
        cacheExpiresAt = now + CACHE_TTL_MS;

        return false;
    }
}

function isMaintenanceExempt(req) {
    const requestPath = req.path || "";

    // Keep administrator pages and APIs accessible.
    if (
        requestPath === "/admin" ||
        requestPath.startsWith("/admin/") ||
        requestPath === "/api/admin" ||
        requestPath.startsWith("/api/admin/")
    ) {
        return true;
    }

    // Keep administrator authentication and session exit available.
    if (
        requestPath === "/api/auth/admin/login" ||
        requestPath === "/api/auth/logout" ||
        requestPath === "/api/auth/me"
    ) {
        return true;
    }

    // Admin pages and the maintenance response may need shared assets.
    if (
        requestPath === "/assets" ||
        requestPath.startsWith("/assets/")
    ) {
        return true;
    }

    return false;
}

async function maintenanceMode(req, res, next) {
    if (isMaintenanceExempt(req)) {
        return next();
    }

    try {
        const enabled = await readMaintenanceState();

        if (!enabled) {
            return next();
        }

        const message = cachedMaintenanceMessage;

        res.set("Retry-After", "300");
        res.set("Cache-Control", "no-store, no-cache, must-revalidate");

        if (req.path.startsWith("/api/")) {
            return res.status(503).json({
                success: false,
                maintenance: true,
                message
            });
        }

        return res.status(503).type("html").send(
            `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>Under Maintenance | Digital Goods Hub</title>
<style>
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;background:#f5f7fb;color:#182230;font-family:Arial,sans-serif}
main{width:100%;max-width:560px;padding:40px 28px;background:#fff;border:1px solid #e5eaf1;border-radius:16px;text-align:center;box-shadow:0 12px 40px rgba(20,35,60,.07)}
h1{margin:0 0 14px;font-size:28px}
p{margin:0;color:#526174;line-height:1.7}
</style>
</head>
<body>
<main>
<h1>We will be back soon</h1>
<p>${escapeHtml(message)}</p>
</main>
</body>
</html>`
        );
    } catch (error) {
        return next(error);
    }
}

module.exports = {
    maintenanceMode,
    invalidateMaintenanceCache
};