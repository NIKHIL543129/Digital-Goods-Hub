"use strict";

const path = require("path");
const fs = require("fs");

const root = __dirname;
require(path.join(root, "node_modules", "dotenv")).config({
    path: path.join(root, ".env")
});

const mysql = require(path.join(root, "node_modules", "mysql2", "promise"));

const testOrders = [
    "DGH-20261213-DB83066E",
    "DGH-20261213-DB9C5C26"
];

const reportFile = process.argv[2];

function q(value) {
    return "`" + String(value).replace(/`/g, "``") + "`";
}

async function main() {
    const db = await mysql.createConnection({
        host: process.env.DB_HOST || "localhost",
        port: Number(process.env.DB_PORT || 3306),
        user: process.env.DB_USER,
        password: process.env.DB_PASSWORD || "",
        database: process.env.DB_NAME
    });

    const report = {
        generatedAt: new Date().toISOString(),
        database: process.env.DB_NAME,
        mode: "READ ONLY - NO DELETIONS",
        orders: [],
        orderDependencies: [],
        packages: [],
        users: [],
        tables: [],
        triggers: [],
        routines: [],
        events: [],
        filesystem: {
            backupCandidates: [],
            temporaryFiles: [],
            cacheFolders: [],
            largeFolders: []
        },
        warnings: []
    };

    try {
        const [identity] = await db.query("SELECT DATABASE() AS db");
        if (identity[0].db !== process.env.DB_NAME) {
            throw new Error("Database identity mismatch.");
        }

        const [tables] = await db.query(
            "SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'BASE TABLE'"
        );

        const tableNames = tables.map(x => x.TABLE_NAME);
        report.tables = tableNames;

        const orderTable = tableNames.find(x => x.toLowerCase() === "orders");
        const packageTable = tableNames.find(x => x.toLowerCase() === "service_packages");
        const userTable = tableNames.find(x => x.toLowerCase() === "users");

        if (!orderTable || !packageTable || !userTable) {
            throw new Error("Expected orders, service_packages or users table not found.");
        }

        const [orderColumns] = await db.query(
            "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?",
            [orderTable]
        );

        const orderColumnNames = orderColumns.map(x => x.COLUMN_NAME);

        if (!orderColumnNames.includes("order_number") || !orderColumnNames.includes("id")) {
            throw new Error("Unexpected orders table schema.");
        }

        const [orders] = await db.query(
            "SELECT * FROM " + q(orderTable) + " WHERE order_number IN (?, ?)",
            testOrders
        );

        report.orders = orders;

        const [fks] = await db.query(
            `SELECT TABLE_NAME, COLUMN_NAME, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME
             FROM information_schema.KEY_COLUMN_USAGE
             WHERE TABLE_SCHEMA = DATABASE()
             AND REFERENCED_TABLE_NAME = ?`,
            [orderTable]
        );

        for (const order of orders) {
            const dependencies = [];

            for (const fk of fks) {
                const [count] = await db.query(
                    "SELECT COUNT(*) AS total FROM " + q(fk.TABLE_NAME) +
                    " WHERE " + q(fk.COLUMN_NAME) + " = ?",
                    [order.id]
                );

                if (Number(count[0].total) > 0) {
                    dependencies.push({
                        table: fk.TABLE_NAME,
                        column: fk.COLUMN_NAME,
                        count: Number(count[0].total)
                    });
                }
            }

            report.orderDependencies.push({
                orderNumber: order.order_number,
                orderId: order.id,
                dependencies
            });
        }

        const [packages] = await db.query(
            "SELECT * FROM " + q(packageTable) + " ORDER BY 1"
        );

        report.packages = packages;

        const [users] = await db.query(
            "SELECT * FROM " + q(userTable) + " ORDER BY 1"
        );

        report.users = users.map(user => {
            const safe = { ...user };
            for (const key of Object.keys(safe)) {
                if (/password|token|secret|otp|hash/i.test(key)) {
                    safe[key] = "[REDACTED]";
                }
            }
            return safe;
        });

        const [triggers] = await db.query(
            "SELECT TRIGGER_NAME, EVENT_OBJECT_TABLE, ACTION_TIMING, EVENT_MANIPULATION FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = DATABASE()"
        );
        report.triggers = triggers;

        const [routines] = await db.query(
            "SELECT ROUTINE_NAME, ROUTINE_TYPE FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = DATABASE()"
        );
        report.routines = routines;

        const [events] = await db.query(
            "SELECT EVENT_NAME, STATUS FROM information_schema.EVENTS WHERE EVENT_SCHEMA = DATABASE()"
        );
        report.events = events;

        const backupPatterns = /\.(backup(?:-[\w.-]+)?|bak|old|orig)$/i;
        const tempPatterns = /\.(tmp|temp|swp|swo)$/i;
        const excluded = /[\\/]?(node_modules|\.git|storage|cleanup-reports)[\\/]/i;

        const allFiles = [];
        const allDirs = [];

        function walk(directory) {
            let entries;
            try {
                entries = fs.readdirSync(directory, { withFileTypes: true });
            } catch {
                return;
            }

            for (const entry of entries) {
                const full = path.join(directory, entry.name);
                const relative = path.relative(root, full);

                if (excluded.test(relative)) continue;

                if (entry.isDirectory()) {
                    allDirs.push({
                        path: relative,
                        name: entry.name
                    });
                    walk(full);
                } else if (entry.isFile()) {
                    const stat = fs.statSync(full);
                    allFiles.push({
                        path: relative,
                        size: stat.size,
                        modified: stat.mtime.toISOString()
                    });
                }
            }
        }

        walk(root);

        report.filesystem.backupCandidates = allFiles
            .filter(x => backupPatterns.test(x.path))
            .sort((a, b) => b.modified.localeCompare(a.modified));

        report.filesystem.temporaryFiles = allFiles
            .filter(x => tempPatterns.test(x.path));

        report.filesystem.cacheFolders = allDirs
            .filter(x => [".cache", ".parcel-cache", ".vite", "coverage"].includes(x.name));

        report.filesystem.largeFolders = allDirs
            .filter(x => /^(backup|backups|old|temp|tmp|test|tests|demo|sample)$/i.test(x.name));

        report.summary = {
            tableCount: tableNames.length,
            confirmedTestOrdersFound: orders.length,
            packageCount: packages.length,
            userCount: users.length,
            foreignKeyDependenciesChecked: fks.length,
            backupFileCandidates: report.filesystem.backupCandidates.length,
            temporaryFileCandidates: report.filesystem.temporaryFiles.length,
            cacheFolderCandidates: report.filesystem.cacheFolders.length,
            possibleUnusedFolders: report.filesystem.largeFolders.length
        };

        report.warnings.push(
            "No database records or project files were deleted.",
            "Customer and package classification requires review of actual records.",
            "Order dependencies must be reviewed before deleting orders.",
            "Important uploads and admin data must remain preserved.",
            "Filesystem folder names alone do not prove a folder is unnecessary."
        );

        fs.writeFileSync(reportFile, JSON.stringify(report, null, 2), {
            encoding: "utf8",
            flag: "wx"
        });

        console.log("\n===== PRE-CLEANUP AUDIT COMPLETE =====");
        console.log(JSON.stringify(report.summary, null, 2));
        console.log("\nReport:", reportFile);

    } finally {
        await db.end();
    }
}

main().catch(error => {
    console.error("AUDIT FAILED:", error.message);
    process.exitCode = 1;
});
