import express from "express";
import { getNotifications, markAllNotificationsRead, markNotificationRead, registerDeviceToken, unregisterDeviceToken } from "../../controller/notification/notificationController.js";
import { verifyAuthToken } from "../../middleware/authMiddleware.js";

const router = express.Router();

// In-app notifications of the signed-in user (any role).
router.get("/", verifyAuthToken, getNotifications);
// Browser push tokens (Firebase Cloud Messaging) of the signed-in user.
router.post("/device-token", verifyAuthToken, registerDeviceToken);
router.delete("/device-token", verifyAuthToken, unregisterDeviceToken);
router.patch("/read-all", verifyAuthToken, markAllNotificationsRead);
router.patch("/:id/read", verifyAuthToken, markNotificationRead);

export default router;
