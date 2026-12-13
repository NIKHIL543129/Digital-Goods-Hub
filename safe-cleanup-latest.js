"use strict";

const fs = require("fs");
const path = require("path");
const mysql = require("mysql2/promise");
require("dotenv").config();

const root = process.cwd();
const stamp = process.env.DGH_CLEANUP_STAMP;
const backupDir = path.join(root, "_safe-cleanup-backups", stamp);
const dbBackup = path.join(backupDir, "database-backup.sql");
const reportPath = path.join(root, "_safe-cleanup-reports", `cleanup-${stamp}.json`);

const targetOrderRef = "DGH-20261213-6202F0BB";

const report = {
  startedAt: new Date().toISOString(),
  backup: {},
  deletedOrders: [],
  deletedDependentRecords: [],
  deletedOldBackupFiles: [],
  preservedLatestBackupFiles: [],
  preserved: [
    "Customer accounts",
    "Published packages",
    "Other genuine orders",
    "Uploads and customer files",
    "Admin data",
    "Configurations",
    "Application source files",
    "Database migrations"
  ],
  skipped: [],
  tests: [],
  errors: []
};

function q(identifier) {
  return "`" + String(identifier).replace(/`/g, "``") + "`";
}

async function main() {
  const config = {
    host: process.env.DB_HOST || "localhost",
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME
  };

  if (!config.user || !config.database) {
    throw new Error("Database configuration incomplete.");
  }

  const db = await mysql.createConnection(config);

  try {
    const [tables] = await db.query(
      "SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA=? AND TABLE_TYPE='BASE TABLE'",
      [config.database]
    );

    const tableNames = tables.map(x => x.TABLE_NAME);

    // Complete database backup before any database deletion.
    const chunks = ["SET FOREIGN_KEY_CHECKS=0;"];

    for (const table of tableNames) {
      const [create] = await db.query(`SHOW CREATE TABLE ${q(table)}`);
      chunks.push(`DROP TABLE IF EXISTS ${q(table)};`);
      chunks.push(create[0]["Create Table"] + ";");

      const [rows] = await db.query(`SELECT * FROM ${q(table)}`);

      for (const row of rows) {
        const columns = Object.keys(row).map(q).join(",");
        const values = Object.values(row).map(v => db.escape(v)).join(",");
        chunks.push(`INSERT INTO ${q(table)} (${columns}) VALUES (${values});`);
      }
    }

    chunks.push("SET FOREIGN_KEY_CHECKS=1;");
    fs.writeFileSync(dbBackup, chunks.join("\n\n"), "utf8");

    if (!fs.existsSync(dbBackup) || fs.statSync(dbBackup).size < 100) {
      throw new Error("Database backup verification failed.");
    }

    report.backup.database = dbBackup;
    report.backup.databaseBytes = fs.statSync(dbBackup).size;
    report.backup.databaseVerified = true;

    const orderTable = tableNames.find(t => t === "orders");
    if (!orderTable) throw new Error("Orders table not found.");

    const [orderColumns] = await db.query(
      "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME=?",
      [config.database, orderTable]
    );

    const cols = orderColumns.map(x => x.COLUMN_NAME);
    const refCol = cols.find(c =>
      ["order_number", "order_ref", "orderNumber", "reference"].includes(c)
    );
    const pk = cols.find(c => c === "id" || c === "order_id");

    if (!refCol || !pk) {
      throw new Error("Could not safely identify order reference and primary key.");
    }

    const [orders] = await db.query(
      `SELECT * FROM ${q(orderTable)} WHERE ${q(refCol)}=?`,
      [targetOrderRef]
    );

    if (orders.length > 1) {
      throw new Error("Duplicate matching order references found. Deletion cancelled.");
    }

    if (orders.length === 0) {
      report.skipped.push({
        type: "order",
        reference: targetOrderRef,
        reason: "Exact order reference not found. No order deleted."
      });
    } else {
      const target = orders[0];
      const orderId = target[pk];

      await db.beginTransaction();

      try {
        const [foreignKeys] = await db.query(
          `SELECT TABLE_NAME, COLUMN_NAME, REFERENCED_COLUMN_NAME
           FROM information_schema.KEY_COLUMN_USAGE
           WHERE TABLE_SCHEMA=?
             AND REFERENCED_TABLE_NAME=?
             AND REFERENCED_COLUMN_NAME=?`,
          [config.database, orderTable, pk]
        );

        for (const fk of foreignKeys) {
          if (fk.TABLE_NAME === orderTable) {
            throw new Error("Self-referencing order foreign key found. Manual review required.");
          }

          const [result] = await db.query(
            `DELETE FROM ${q(fk.TABLE_NAME)} WHERE ${q(fk.COLUMN_NAME)}=?`,
            [orderId]
          );

          if (result.affectedRows > 0) {
            report.deletedDependentRecords.push({
              table: fk.TABLE_NAME,
              foreignKeyColumn: fk.COLUMN_NAME,
              orderId,
              rowsDeleted: result.affectedRows
            });
          }
        }

        const [deleted] = await db.query(
          `DELETE FROM ${q(orderTable)} WHERE ${q(pk)}=? AND ${q(refCol)}=?`,
          [orderId, targetOrderRef]
        );

        if (deleted.affectedRows !== 1) {
          throw new Error("Order deletion count mismatch.");
        }

        await db.commit();

        report.deletedOrders.push({
          reference: targetOrderRef,
          id: orderId,
          reason: "Exact order reference supplied and identified as a testing order."
        });
      } catch (error) {
        await db.rollback();
        throw error;
      }
    }

    const [fkCheck] = await db.query(
      `SELECT COUNT(*) AS total
       FROM information_schema.TABLE_CONSTRAINTS
       WHERE CONSTRAINT_SCHEMA=? AND CONSTRAINT_TYPE='FOREIGN KEY'`,
      [config.database]
    );

    report.database = {
      connected: true,
      tableCount: tableNames.length,
      foreignKeyConstraints: fkCheck[0].total,
      transactionCommitted: true
    };
  } finally {
    await db.end();
  }

  // Keep the newest dated backup for each original file.
  // Only files with the exact generated backup suffix are eligible.
  const groups = new Map();

  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);

      if (entry.isDirectory()) {
        if ([
          "node_modules", ".git", "storage", "uploads",
          "_safe-cleanup-backups", "_safe-cleanup-reports"
        ].includes(entry.name)) continue;

        walk(full);
        continue;
      }

      if (!entry.isFile()) continue;

      const match = entry.name.match(/^(.*)\.backup-(\d{8}-\d{6})$/i);
      if (!match) continue;

      const relative = path.relative(root, full);
      const groupKey = path.join(path.dirname(relative), match[1]).toLowerCase();

      if (!groups.has(groupKey)) groups.set(groupKey, []);
      groups.get(groupKey).push({
        path: full,
        relative,
        timestamp: match[2]
      });
    }
  }

  walk(root);

  for (const files of groups.values()) {
    files.sort((a, b) => b.timestamp.localeCompare(a.timestamp));

    report.preservedLatestBackupFiles.push(files[0].relative);

    for (const oldFile of files.slice(1)) {
      fs.unlinkSync(oldFile.path);
      report.deletedOldBackupFiles.push({
        path: oldFile.relative,
        reason: "Older dated backup; latest copy of the same original file retained."
      });
    }
  }

  report.completedAt = new Date().toISOString();
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2), "utf8");

  console.log("\n===== CLEANUP RESULT =====");
  console.log(JSON.stringify(report, null, 2));
  console.log("\nReport:", reportPath);
}

main().catch(error => {
  report.errors.push(error.message);
  report.completedAt = new Date().toISOString();

  try {
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2), "utf8");
  } catch (_) {}

  console.error("\nCLEANUP STOPPED:", error.message);
  process.exitCode = 1;
});
