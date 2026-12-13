"use strict";

const multer = require("multer");
const fs = require("fs");
const path = require("path");
const { randomUUID } = require("crypto");

const uploadDirectory = path.resolve(
    __dirname,
    "../../storage/uploads/services"
);

const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
        fileSize: 5 * 1024 * 1024,
        files: 1,
        fields: 0
    }
});

function detectImageExtension(buffer) {
    if (
        buffer.length >= 3 &&
        buffer[0] === 0xFF &&
        buffer[1] === 0xD8 &&
        buffer[2] === 0xFF
    ) {
        return ".jpg";
    }

    const pngSignature = Buffer.from([
        0x89, 0x50, 0x4E, 0x47,
        0x0D, 0x0A, 0x1A, 0x0A
    ]);

    if (
        buffer.length >= 8 &&
        buffer.subarray(0, 8).equals(pngSignature)
    ) {
        return ".png";
    }

    if (
        buffer.length >= 12 &&
        buffer.toString("ascii", 0, 4) === "RIFF" &&
        buffer.toString("ascii", 8, 12) === "WEBP"
    ) {
        return ".webp";
    }

    return null;
}

function uploadServiceImage(req, res) {
    upload.single("image")(req, res, async (error) => {
        if (error) {
            const message = error.code === "LIMIT_FILE_SIZE"
                ? "Image must be 5 MB or smaller."
                : error.code === "LIMIT_UNEXPECTED_FILE"
                    ? "Unexpected upload field."
                    : "The image could not be uploaded.";

            return res.status(400).json({
                success: false,
                message
            });
        }

        if (!req.file || !Buffer.isBuffer(req.file.buffer)) {
            return res.status(400).json({
                success: false,
                message: "Please select an image to upload."
            });
        }

        const extension = detectImageExtension(req.file.buffer);

        if (!extension) {
            return res.status(400).json({
                success: false,
                message: "Only valid JPEG, PNG and WebP images are allowed."
            });
        }

        const filename = `${randomUUID()}${extension}`;
        const destination = path.join(uploadDirectory, filename);

        try {
            await fs.promises.mkdir(uploadDirectory, {
                recursive: true
            });

            await fs.promises.writeFile(
                destination,
                req.file.buffer,
                { flag: "wx", mode: 0o644 }
            );

            return res.status(201).json({
                success: true,
                message: "Image uploaded successfully.",
                imageUrl: `/uploads/services/${filename}`
            });
        } catch (writeError) {
            console.error(
                "Service image upload failed:",
                writeError.message
            );

            return res.status(500).json({
                success: false,
                message: "The server could not save this image."
            });
        }
    });
}

module.exports = {
    uploadServiceImage
};