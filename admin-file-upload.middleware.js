"use strict";

const multer = require("multer");

const MAX_FILE_SIZE = 10 * 1024 * 1024;

const ALLOWED_TYPES = new Map([
    [".jpg", ["image/jpeg"]],
    [".jpeg", ["image/jpeg"]],
    [".png", ["image/png"]],
    [".webp", ["image/webp"]],
    [".pdf", ["application/pdf"]],
    [".docx", ["application/vnd.openxmlformats-officedocument.wordprocessingml.document"]],
    [".zip", ["application/zip", "application/x-zip-compressed"]]
]);

const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
        fileSize: MAX_FILE_SIZE,
        files: 1,
        fields: 5,
        parts: 7
    },
    fileFilter(req, file, callback) {
        const path = require("path");
        const extension = path.extname(file.originalname).toLowerCase();
        const allowedMimes = ALLOWED_TYPES.get(extension);

        if (!allowedMimes || !allowedMimes.includes(file.mimetype)) {
            const error = new Error("This file type is not allowed.");
            error.status = 400;
            return callback(error);
        }

        return callback(null, true);
    }
}).single("file");

function uploadAdminFile(req, res, next) {
    upload(req, res, (error) => {
        if (!error) return next();

        if (error instanceof multer.MulterError) {
            const message = error.code === "LIMIT_FILE_SIZE"
                ? "File size cannot exceed 10 MB."
                : "The uploaded file could not be accepted.";

            return res.status(400).json({
                success: false,
                message
            });
        }

        return res.status(error.status || 400).json({
            success: false,
            message: error.message || "File upload failed."
        });
    });
}

module.exports = {
    uploadAdminFile
};
