import HttpStatus from "http-status-codes";
import { sendErrorResponse, sendSuccessResponse } from "../../utilis/response.js";
import { PushService } from "../../services/notification/push.js";
import { NotificationService } from "../../services/notification/notification.js";
import { handleError } from "../../utilis/records.js";

// Every call works on the signed-in user's own notifications only.
export const getNotifications = async (req, res) => {
  try {
    return sendSuccessResponse(res, "Notifications retrieved successfully", await NotificationService.list(req.userData._id));
  } catch (error) { return handleError(res, error, "Notification list error"); }
};

export const markNotificationRead = async (req, res) => {
  try {
    return sendSuccessResponse(res, "Notification marked as read", await NotificationService.markRead(req.userData._id, req.params.id));
  } catch (error) { return handleError(res, error, "Notification read error"); }
};

export const markAllNotificationsRead = async (req, res) => {
  try {
    return sendSuccessResponse(res, "All notifications marked as read", await NotificationService.markAllRead(req.userData._id));
  } catch (error) { return handleError(res, error, "Notification read-all error"); }
};

// ---------- browser push (Firebase Cloud Messaging) ----------

const fcmToken = (req) => {
  const token = typeof req.body?.token === "string" ? req.body.token.trim() : "";
  return token && token.length <= 4096 ? token : null;
};

/** Saves this browser's push token for the signed-in user. */
export const registerDeviceToken = async (req, res) => {
  try {
    const token = fcmToken(req);
    if (!token) return sendErrorResponse(res, "A valid push token is required", HttpStatus.BAD_REQUEST);
    await PushService.register(req.userData._id, token, req.headers["user-agent"]);
    return sendSuccessResponse(res, "Push notifications turned on for this browser", { enabled: PushService.enabled });
  } catch (error) { return handleError(res, error, "Push token register error"); }
};

/** Stops push to this browser (on sign-out). */
export const unregisterDeviceToken = async (req, res) => {
  try {
    const token = fcmToken(req);
    if (!token) return sendErrorResponse(res, "A valid push token is required", HttpStatus.BAD_REQUEST);
    await PushService.unregister(req.userData._id, token);
    return sendSuccessResponse(res, "Push notifications turned off for this browser", {});
  } catch (error) { return handleError(res, error, "Push token remove error"); }
};
