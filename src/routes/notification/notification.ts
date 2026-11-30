import express from "express";
import { getNotifications, markAllNotificationsRead, markNotificationRead } from "../../controller/notification/notificationController.js";
import { verifyAuthToken } from "../../middleware/authMiddleware.js";

const router = express.Router();

// In-app notifications of the signed-in user (any role).
router.get("/", verifyAuthToken, getNotifications);
router.patch("/read-all", verifyAuthToken, markAllNotificationsRead);
router.patch("/:id/read", verifyAuthToken, markNotificationRead);

export default router;
