"use strict";

const path = require("path");
const fs = require("fs");

const projectRoot = __dirname;

const dotenv = require(path.join(projectRoot, "node_modules", "dotenv"));
const mysql = require(path.join(projectRoot, "node_modules", "mysql2", "promise"));

dotenv.config({
    path: path.join(projectRoot, ".env")
});

function quoteIdentifier(value) {
    return "`" + String(value).replace(/`/g, "``") + "`";
}

async function main() {
    const outputFile = process.argv[2];

    if (!outputFile) {
        throw new Error("Backup output path was not supplied.");
    }

    if (fs.existsSync(outputFile)) {
        throw new Error("Backup file already exists. Refusing to overwrite.");
    }

    if (!process.env.DB_NAME || !process.env.DB_USER) {
        throw new Error("DB_NAME or DB_USER is missing from configuration.");
    }

    const db = await mysql.createConnection({
        host: process.env.DB_HOST || "localhost",
        port: Number(process.env.DB_PORT || 3306),
        user: process.env.DB_USER,
        password: process.env.DB_PASSWORD || "",
        database: process.env.DB_NAME,
        charset: "utf8mb4",
        dateStrings: true,
        supportBigNumbers: true,
        bigNumberStrings: true
    });

    const output = [];

    try {
        const [identity] = await db.query("SELECT DATABASE() AS db");

        if (identity[0].db !== process.env.DB_NAME) {
            throw new Error("Connected database does not match configured DB_NAME.");
        }

        output.push("-- DIGITAL GOODS HUB DATABASE BACKUP");
        output.push("-- Created: " + new Date().toISOString());
        output.push("-- Database: " + process.env.DB_NAME);
        output.push("SET FOREIGN_KEY_CHECKS=0;");
        output.push("SET NAMES utf8mb4;");
        output.push("");

        const [objects] = await db.query("SHOW FULL TABLES");

        if (!objects.length) {
            throw new Error("Database contains no tables.");
        }

        const tableKey = Object.keys(objects[0])[0];
        const typeKey = Object.keys(objects[0])[1];

        const tables = objects.filter(row => row[typeKey] === "BASE TABLE");
        const views = objects.filter(row => row[typeKey] === "VIEW");

        for (const item of tables) {
            const table = item[tableKey];
            const safeName = quoteIdentifier(table);

            const [schemaRows] = await db.query(
                "SHOW CREATE TABLE " + safeName
            );

            const createSql = schemaRows[0]["Create Table"];

            if (!createSql) {
                throw new Error("Schema export failed: " + table);
            }

            output.push("-- TABLE: " + table);
            output.push("DROP TABLE IF EXISTS " + safeName + ";");
            output.push(createSql + ";");
            output.push("");

            const [rows] = await db.query(
                "SELECT * FROM " + safeName
            );

            if (rows.length) {
                const columns = Object.keys(rows[0]);
                const columnSql = columns.map(quoteIdentifier).join(", ");

                for (const row of rows) {
                    const values = columns.map(column => {
                        const value = row[column];

                        if (value === null || value === undefined) {
                            return "NULL";
                        }

                        if (Buffer.isBuffer(value)) {
                            return "X'" + value.toString("hex") + "'";
                        }

                        return mysql.escape(value);
                    });

                    output.push(
                        "INSERT INTO " + safeName +
                        " (" + columnSql + ") VALUES (" +
                        values.join(", ") + ");"
                    );
                }
            }

            output.push("");
            console.log("Backed up:", table, "| Rows:", rows.length);
        }

        for (const item of views) {
            const view = item[tableKey];

            const [viewRows] = await db.query(
                "SHOW CREATE VIEW " + quoteIdentifier(view)
            );

            const createView = viewRows[0]["Create View"];

            if (!createView) {
                throw new Error("View export failed: " + view);
            }

            output.push("-- VIEW: " + view);
            output.push("DROP VIEW IF EXISTS " + quoteIdentifier(view) + ";");
            output.push(createView + ";");
            output.push("");
        }

        output.push("SET FOREIGN_KEY_CHECKS=1;");
        output.push("-- END OF DATABASE BACKUP");

        const sql = output.join("\n");

        fs.writeFileSync(outputFile, sql, {
            encoding: "utf8",
            flag: "wx"
        });

        const saved = fs.readFileSync(outputFile, "utf8");

        if (
            saved.length < 100 ||
            !saved.includes("END OF DATABASE BACKUP") ||
            !saved.includes("DIGITAL GOODS HUB DATABASE BACKUP")
        ) {
            throw new Error("Backup verification failed.");
        }

        console.log("\nDATABASE BACKUP SUCCESS");
        console.log("Database:", process.env.DB_NAME);
        console.log("Tables:", tables.length);
        console.log("Views:", views.length);
        console.log("Rows exported:", tables.length);
        console.log("File size:", Buffer.byteLength(saved), "bytes");
        console.log("Backup:", outputFile);

    } finally {
        await db.end();
    }
}

main().catch(error => {
    console.error("\nDATABASE BACKUP FAILED:", error.message);
    process.exitCode = 1;
});
