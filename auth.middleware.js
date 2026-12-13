"use strict";

const db = require("../config/database");

function clearAdminSession(req, res, next) {
    req.session.destroy((error) => {
        if (error) return next(error);

        res.clearCookie("dgh.sid", {
            httpOnly: true,
            sameSite: "lax",
            secure: process.env.NODE_ENV === "production",
            path: "/"
        });

        return res.redirect("/admin/login.html");
    });
}

async function requireCustomerPage(req, res, next) {
    const sessionUser = req.session?.user;

    if (!sessionUser?.id || sessionUser.role !== "customer") {
        return res.redirect("/login.html");
    }

    try {
        const [rows] = await db.execute(
            `SELECT id, full_name, email, role, status, email_verified_at
             FROM users
             WHERE id = ?
             LIMIT 1`,
            [sessionUser.id]
        );

        const user = rows[0];

        if (
            !user ||
            user.role !== "customer" ||
            user.status !== "active" ||
            !user.email_verified_at
        ) {
            return req.session.destroy((error) => {
                if (error) {
                    console.error("Customer page session cleanup warning:", error);
                }

                res.clearCookie("dgh.sid", {
                    httpOnly: true,
                    sameSite: "lax",
                    secure: process.env.NODE_ENV === "production",
                    path: "/"
                });

                return res.redirect("/login.html");
            });
        }

        req.session.user = {
            id: user.id,
            fullName: user.full_name,
            email: user.email,
            role: user.role
        };

        return next();

    } catch (error) {
        return next(error);
    }
}

async function requireAdminPage(req, res, next) {
    // Login page and public admin JavaScript assets must remain accessible.
    // Admin HTML pages and APIs remain protected by their own middleware.
    if (
        req.path === "/login.html" ||
        req.path.startsWith("/js/")
    ) {
        return next();
    }

    const sessionUser = req.session?.user;

    if (!sessionUser?.id || sessionUser.role !== "admin") {
        return res.redirect("/admin/login.html");
    }

    try {
        const [users] = await db.execute(
            `SELECT id, full_name, email, role, status, email_verified_at
             FROM users
             WHERE id = ?
             LIMIT 1`,
            [sessionUser.id]
        );

        const user = users[0];

        if (!user || user.role !== "admin" || user.status !== "active" || !user.email_verified_at) {
            return clearAdminSession(req, res, next);
        }

        req.session.user = {
            id: user.id,
            fullName: user.full_name,
            email: user.email,
            role: "admin"
        };

        return next();

    } catch (error) {
        return next(error);
    }
}

module.exports = {
    requireCustomerPage,
    requireAdminPage
};

