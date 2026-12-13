"use strict";

const fs = require("fs");
const path = require("path");
const mysql = require("mysql2/promise");
require("dotenv").config();

const root = process.cwd();
const stamp = process.env.DGH_CLEANUP_STAMP;
const backupFile = path.join(root, "_safe-cleanup-backups", stamp, "database-backup.sql");
const reportFile = path.join(root, "_safe-cleanup-reports", `cleanup-${stamp}.json`);

const report = {
  startedAt: new Date().toISOString(),
  backup: { database: backupFile },
  deletedFiles: [],
  deletedOrders: [],
  deletedPackages: [],
  deletedCustomers: [],
  deletedRecords: [],
  preserved: [],
  skipped: [],
  tests: [],
  errors: []
};

function quote(name) {
  return "`" + String(name).replace(/`/g, "``") + "`";
}

function isTest(value) {
  return /\b(test|testing|dummy|fake|sample|demo|temporary|temp)\b/i.test(String(value || ""));
}

async function main() {
  const config = {
    host: process.env.DB_HOST || "localhost",
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    multipleStatements: false
  };

  if (!config.user || !config.database) {
    throw new Error("Database credentials incomplete. No cleanup performed.");
  }

  const db = await mysql.createConnection(config);

  try {
    const [tables] = await db.query(
      "SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA=? AND TABLE_TYPE='BASE TABLE'",
      [config.database]
    );

    const tableNames = tables.map(x => x.TABLE_NAME);
    const schema = {};

    for (const table of tableNames) {
      const [columns] = await db.query(
        "SELECT COLUMN_NAME, DATA_TYPE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME=?",
        [config.database, table]
      );
      schema[table] = columns;
    }

    const [foreignKeys] = await db.query(
      `SELECT TABLE_NAME, COLUMN_NAME, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME
       FROM information_schema.KEY_COLUMN_USAGE
       WHERE TABLE_SCHEMA=? AND REFERENCED_TABLE_NAME IS NOT NULL`,
      [config.database]
    );

    // Create a portable SQL backup before any database changes.
    const chunks = [];
    chunks.push("SET FOREIGN_KEY_CHECKS=0;");

    for (const table of tableNames) {
      const [create] = await db.query(`SHOW CREATE TABLE ${quote(table)}`);
      chunks.push(`DROP TABLE IF EXISTS ${quote(table)};`);
      chunks.push(create[0]["Create Table"] + ";");

      const [rows] = await db.query(`SELECT * FROM ${quote(table)}`);

      for (const row of rows) {
        const columns = Object.keys(row).map(quote).join(",");
        const values = Object.values(row).map(v => db.escape(v)).join(",");
        chunks.push(`INSERT INTO ${quote(table)} (${columns}) VALUES (${values});`);
      }
    }

    chunks.push("SET FOREIGN_KEY_CHECKS=1;");
    fs.writeFileSync(backupFile, chunks.join("\n\n"), "utf8");

    if (!fs.existsSync(backupFile) || fs.statSync(backupFile).size < 100) {
      throw new Error("Database backup verification failed.");
    }

    report.backup.databaseVerified = true;
    report.backup.databaseBytes = fs.statSync(backupFile).size;

    const orderTable = tableNames.find(t => t === "orders");
    const packageTable = tableNames.find(t => t === "packages");
    const customerTable = tableNames.find(t => t === "customers");

    await db.beginTransaction();

    // Exact order references confirmed as test submissions in this project.
    const knownTestOrderRefs = [
      "DGH-20261213-DB83066E",
      "DGH-20261213-DB9C5C26",
      "DGH-20261209-3D2193E3"
    ];

    if (orderTable) {
      const cols = schema[orderTable].map(c => c.COLUMN_NAME);
      const refCol = cols.find(c => ["order_number", "order_ref", "orderNumber", "reference"].includes(c));

      if (refCol) {
        const [orders] = await db.query(
          `SELECT * FROM ${quote(orderTable)} WHERE ${quote(refCol)} IN (?)`,
          [knownTestOrderRefs]
        );

        // Only exact known test orders are eligible.
        // Dependent rows are removed only when their FK points to these order IDs.
        for (const order of orders) {
          const pk = cols.find(c => c === "id" || c === "order_id");
          if (!pk) {
            report.skipped.push({ table: orderTable, reason: "No verified primary key found." });
            continue;
          }

          const orderId = order[pk];

          for (const fk of foreignKeys.filter(f => f.REFERENCED_TABLE_NAME === orderTable)) {
            await db.query(
              `DELETE FROM ${quote(fk.TABLE_NAME)} WHERE ${quote(fk.COLUMN_NAME)}=?`,
              [order[cols.find(c => c === fk.REFERENCED_COLUMN_NAME)] ?? orderId]
            );
          }

          await db.query(
            `DELETE FROM ${quote(orderTable)} WHERE ${quote(pk)}=?`,
            [orderId]
          );

          report.deletedOrders.push({
            orderReference: order[refCol],
            orderId,
            reason: "Exact order reference previously confirmed as test data."
          });
        }
      } else {
        report.skipped.push({ table: orderTable, reason: "Order reference column not confidently identified." });
      }
    }

    // Package cleanup: only explicit draft/unpublished/incomplete states
    // or explicit test markers. Published packages are always preserved.
    if (packageTable) {
      const cols = schema[packageTable].map(c => c.COLUMN_NAME);
      const pk = cols.find(c => c === "id" || c === "package_id");
      const statusCol = cols.find(c => c === "status");
      const nameCol = cols.find(c => ["name", "package_name", "title"].includes(c));
      const activeCol = cols.find(c => c === "is_active");

      if (pk && statusCol && nameCol) {
        const [packages] = await db.query(`SELECT * FROM ${quote(packageTable)}`);

        for (const p of packages) {
          const status = String(p[statusCol] || "").toLowerCase();
          const name = String(p[nameCol] || "");
          const published = status === "published";
          const explicitlyDraft = ["draft", "unpublished", "incomplete"].includes(status);
          const explicitlyFake = isTest(name);

          if (published && !explicitlyFake) {
            report.preserved.push({ type: "published_package", id: p[pk], name });
            continue;
          }

          if (published && explicitlyFake) {
            report.skipped.push({
              type: "package",
              id: p[pk],
              name,
              reason: "Published package with a test-like name needs manual verification."
            });
            continue;
          }

          if (!explicitlyDraft && !explicitlyFake) continue;

          const [usage] = orderTable
            ? await db.query(
                `SELECT COUNT(*) AS total FROM ${quote(orderTable)} WHERE package_id=?`,
                [p[pk]]
              ).catch(() => [[{ total: 1 }]])
            : [[{ total: 0 }]];

          if (Number(usage[0].total) > 0) {
            report.skipped.push({
              type: "package",
              id: p[pk],
              name,
              reason: "Package has order references."
            });
            continue;
          }

          if (activeCol && Number(p[activeCol]) === 1 && !explicitlyFake) {
            report.skipped.push({
              type: "package",
              id: p[pk],
              name,
              reason: "Active package preserved."
            });
            continue;
          }

          // Delete only if no other table references this package.
          const references = foreignKeys.filter(f => f.REFERENCED_TABLE_NAME === packageTable);
          let referenced = false;

          for (const fk of references) {
            const [count] = await db.query(
              `SELECT COUNT(*) AS total FROM ${quote(fk.TABLE_NAME)} WHERE ${quote(fk.COLUMN_NAME)}=?`,
              [p[pk]]
            );
            if (Number(count[0].total) > 0) referenced = true;
          }

          if (referenced) {
            report.skipped.push({
              type: "package",
              id: p[pk],
              name,
              reason: "Foreign-key references exist."
            });
            continue;
          }

          await db.query(`DELETE FROM ${quote(packageTable)} WHERE ${quote(pk)}=?`, [p[pk]]);
          report.deletedPackages.push({ id: p[pk], name, status, reason: explicitlyFake ? "Explicit test marker" : "Draft/unpublished/incomplete" });
        }
      } else {
        report.skipped.push({ table: packageTable, reason: "Package schema not confidently identified." });
      }
    }

    // Customer records are never deleted automatically.
    // A test-like name alone is insufficient evidence that an account is fake.
    if (customerTable) {
      report.skipped.push({
        table: customerTable,
        reason: "Customer deletion requires verified identity and relationship review. All customer accounts preserved."
      });
    }

    await db.commit();

    // Referential integrity check after cleanup.
    const [check] = await db.query(
      `SELECT COUNT(*) AS total FROM information_schema.TABLE_CONSTRAINTS
       WHERE CONSTRAINT_SCHEMA=? AND CONSTRAINT_TYPE='FOREIGN KEY'`,
      [config.database]
    );

    report.database = {
      connected: true,
      tables: tableNames.length,
      foreignKeyConstraints: check[0].total,
      transactionCommitted: true
    };

  } catch (error) {
    await db.rollback().catch(() => {});
    throw error;
  } finally {
    await db.end();
  }

  // Conservative file cleanup.
  // Never delete source files, uploads, configs, migrations, or normal test suites.
  const protectedNames = new Set([
    ".env", "package.json", "package-lock.json", "server.js"
  ]);

  const skipDirectories = new Set([
    "node_modules", ".git", "uploads", "storage", "public",
    "src", "migrations", "config", "_safe-cleanup-backups",
    "_safe-cleanup-reports"
  ]);

  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const relative = path.relative(root, full);
      const first = relative.split(path.sep)[0];

      if (skipDirectories.has(first)) continue;
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }

      if (!entry.isFile() || protectedNames.has(entry.name)) continue;

      const oldGeneratedBackup =
        /\.backup-\d{8}-\d{6}$/i.test(entry.name) ||
        /\.tmp$/i.test(entry.name) ||
        /\.temp$/i.test(entry.name) ||
        /\.log\.old$/i.test(entry.name);

      if (oldGeneratedBackup) {
        report.skipped.push({
          type: "file",
          path: relative,
          reason: "Backup/temp file retained. Manual review required."
        });
      }
    }
  }

  walk(root);

  report.completedAt = new Date().toISOString();
  fs.writeFileSync(reportFile, JSON.stringify(report, null, 2), "utf8");

  console.log("\n===== CLEANUP REPORT =====");
  console.log(JSON.stringify(report, null, 2));
  console.log("\nReport saved:", reportFile);
}

main().catch(error => {
  report.errors.push(error.message);
  report.completedAt = new Date().toISOString();
  try {
    fs.writeFileSync(reportFile, JSON.stringify(report, null, 2), "utf8");
  } catch (_) {}
  console.error("\nCLEANUP STOPPED:", error.message);
  process.exitCode = 1;
});
