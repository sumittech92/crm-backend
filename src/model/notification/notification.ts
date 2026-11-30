import mongoose, { Schema, Document, Types } from "mongoose";

export const notificationTypes = ["enquiry", "feeSubmitted", "feeApproved", "feeRejected", "taskSubmitted", "notice", "homework", "assignment", "result", "entrance", "general"] as const;
export type NotificationType = (typeof notificationTypes)[number];

/** Notifications are removed automatically this long after they were created. */
export const NOTIFICATION_TTL_SECONDS = 90 * 24 * 60 * 60;

/** One in-app notification for one signed-in user (Auth), raised automatically by activity in the institute. */
export interface NotificationDocument extends Document {
    recipient: Types.ObjectId;
    // Institute (owner Auth) the activity belongs to; null for platform-level notifications.
    adminId: Types.ObjectId | null;
    type: NotificationType;
    title: string;
    body: string | null;
    // Frontend route to open, e.g. "/client/admissions" or "/student/notices".
    link: string | null;
    read: boolean;
    createdAt: Date;
    updatedAt: Date;
}

const notificationSchema = new Schema<NotificationDocument>(
    {
        recipient: { type: Schema.Types.ObjectId, ref: "Auth", required: true },
        adminId: { type: Schema.Types.ObjectId, ref: "Auth", default: null },
        type: { type: String, enum: notificationTypes, default: "general" },
        title: { type: String, required: true, trim: true },
        body: { type: String, default: null, trim: true },
        link: { type: String, default: null },
        read: { type: Boolean, default: false },
    },
    { timestamps: true, versionKey: false, collection: "Notifications" }
);

notificationSchema.index({ recipient: 1, read: 1, createdAt: -1 });
notificationSchema.index({ createdAt: 1 }, { expireAfterSeconds: NOTIFICATION_TTL_SECONDS });

const Notification = mongoose.model<NotificationDocument>("Notification", notificationSchema);
export default Notification;
