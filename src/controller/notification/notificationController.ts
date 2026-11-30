import { sendSuccessResponse } from "../../utilis/response.js";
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
