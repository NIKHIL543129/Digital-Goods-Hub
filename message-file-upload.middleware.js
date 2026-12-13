"use strict";

const multer = require("multer");
const path = require("path");

const MAX_FILES = 5;
const MAX_FILE_SIZE = 10 * 1024 * 1024;

const allowedTypes = {
    ".jpg": ["image/jpeg"],
    ".jpeg": ["image/jpeg"],
    ".png": ["image/png"],
    ".webp": ["image/webp"],
    ".pdf": ["application/pdf"],
    ".doc": ["application/msword"],
    ".docx": [
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    ],
    ".zip": ["application/zip", "application/x-zip-compressed"]
};

const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
        files: MAX_FILES,
        fileSize: MAX_FILE_SIZE,
        fields: 10,
        parts: 20
    },
    fileFilter(req, file, callback) {
        const extension = path.extname(file.originalname).toLowerCase();
        const allowedMimes = allowedTypes[extension];

        if (!allowedMimes || !allowedMimes.includes(file.mimetype)) {
            return callback(
                new Error(
                    "Unsupported attachment. Use JPG, PNG, WEBP, PDF, DOC, DOCX or ZIP."
                )
            );
        }

        callback(null, true);
    }
});

function uploadMessageFiles(req, res, next) {
    upload.array("attachments", MAX_FILES)(req, res, error => {
        if (!error) return next();

        if (error instanceof multer.MulterError) {
            if (error.code === "LIMIT_FILE_SIZE") {
                return res.status(400).json({
                    success: false,
                    message: "Each attachment must be 10 MB or smaller."
                });
            }

            if (error.code === "LIMIT_FILE_COUNT") {
                return res.status(400).json({
                    success: false,
                    message: "You can attach a maximum of 5 files."
                });
            }

            return res.status(400).json({
                success: false,
                message: "Attachment upload limit exceeded."
            });
        }

        return res.status(400).json({
            success: false,
            message: error.message || "The selected attachment could not be uploaded."
        });
    });
}

module.exports = { uploadMessageFiles };