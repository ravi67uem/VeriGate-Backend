const express = require("express");
const router = express.Router();
const toolController = require("../controllers/toolController");
const contentController = require("../controllers/contentController");
const { uploadMemory } = require("../middleware/upload");
const { isAdmin } = require("../middleware/auth");

router.post("/api/generate-invoice", toolController.generateInvoice);
router.post("/api/generate-report", uploadMemory.single("file"), toolController.generateReport);
router.get("/api/report-pricing", toolController.getReportPricing);
router.post("/api/report-pricing", isAdmin, toolController.updateReportPricingHandler);
router.post("/api/report-pricing/reset", isAdmin, toolController.resetReportPricingHandler);
router.post("/api/deduct-image-cost", toolController.deductImageCost);
router.get("/api/report-history", toolController.getReportHistory);
router.get("/api/tools/:toolName", toolController.serveTool);
router.post("/api/rewrite-content", contentController.rewriteContent);

module.exports = router;
