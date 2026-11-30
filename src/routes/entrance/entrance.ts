import express from "express";
import { createEntrance, getEntrances, getApplicants, updateEntrance, saveCandidates, deleteEntrance, moveToAdmissions, getOpenTests, registerOnline, lookupCandidate } from "../../controller/entrance/entranceController.js";
import { rateLimit } from "../../middleware/rateLimit.js";
import { verifyAuthToken, requireAdmin } from "../../middleware/authMiddleware.js";
import { validateCreateEntrance, validateUpdateEntrance, validateEntranceCandidates, validatePublicRegistration, validatePublicLookup } from "../../validation/entrance.js";

const router = express.Router();
const publicLimit = rateLimit({ windowMs: 10 * 60 * 1000, max: 20, message: "Too many requests from this device. Please try again in a few minutes." });

// Public website (no sign-in): open tests, online registration, admit card / result lookup.
router.get("/public/:siteSlug", getOpenTests);
router.post("/public/:siteSlug/lookup", publicLimit, validatePublicLookup, lookupCandidate);
router.post("/public/:siteSlug/:entranceCode/register", publicLimit, validatePublicRegistration, registerOnline);

// School admission entrance tests for primary classes. Owner only.
router.post("/create", verifyAuthToken, requireAdmin, validateCreateEntrance, createEntrance);
router.get("/", verifyAuthToken, requireAdmin, getEntrances);
router.get("/applicants", verifyAuthToken, requireAdmin, getApplicants);
router.post("/:id/admissions", verifyAuthToken, requireAdmin, moveToAdmissions);
router.put("/:id/candidates", verifyAuthToken, requireAdmin, validateEntranceCandidates, saveCandidates);
router.patch("/:id", verifyAuthToken, requireAdmin, validateUpdateEntrance, updateEntrance);
router.delete("/:id", verifyAuthToken, requireAdmin, deleteEntrance);

export default router;
