"use strict";

const crypto = require("crypto");

function generateToken(req) {
    if (!req.session) {
        throw new Error("Session is required for CSRF token generation.");
    }

    if (!req.session.csrfToken) {
        req.session.csrfToken = crypto.randomBytes(32).toString("hex");
    }

    return req.session.csrfToken;
}

function revokeToken(req) {
    if (req.session) {
        delete req.session.csrfToken;
    }
}

function csrfSynchronisedProtection(req, res, next) {
    const safeMethods = ["GET", "HEAD", "OPTIONS"];

    if (safeMethods.includes(req.method.toUpperCase())) {
        return next();
    }

    const suppliedToken = req.headers["x-csrf-token"];
    const storedToken = req.session?.csrfToken;

    if (
        typeof suppliedToken !== "string" ||
        typeof storedToken !== "string"
    ) {
        return res.status(403).json({
            success: false,
            message: "Invalid or missing CSRF token.",
            code: "EBADCSRFTOKEN"
        });
    }

    const supplied = Buffer.from(suppliedToken);
    const stored = Buffer.from(storedToken);

    if (
        supplied.length !== stored.length ||
        !crypto.timingSafeEqual(supplied, stored)
    ) {
        return res.status(403).json({
            success: false,
            message: "Invalid or missing CSRF token.",
            code: "EBADCSRFTOKEN"
        });
    }

    next();
}

module.exports = {
    generateToken,
    revokeToken,
    csrfSynchronisedProtection
};
