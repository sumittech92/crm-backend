import mongoose, { Schema, Document, Types } from "mongoose";

/** Unused browser tokens are removed automatically this long after they were last registered. */
export const DEVICE_TOKEN_TTL_SECONDS = 60 * 24 * 60 * 60;

/** One browser (Firebase Cloud Messaging token) that receives push notifications for one signed-in user. */
export interface DeviceTokenDocument extends Document {
    user: Types.ObjectId;
    token: string;
    userAgent: string | null;
    createdAt: Date;
    updatedAt: Date;
}

const deviceTokenSchema = new Schema<DeviceTokenDocument>(
    {
        user: { type: Schema.Types.ObjectId, ref: "Auth", required: true },
        // A token belongs to one browser, so it is unique: a new sign-in on the same browser moves it to the new user.
        token: { type: String, required: true, unique: true },
        userAgent: { type: String, default: null },
    },
    { timestamps: true, versionKey: false, collection: "DeviceTokens" }
);

deviceTokenSchema.index({ user: 1 });
deviceTokenSchema.index({ updatedAt: 1 }, { expireAfterSeconds: DEVICE_TOKEN_TTL_SECONDS });

const DeviceToken = mongoose.model<DeviceTokenDocument>("DeviceToken", deviceTokenSchema);
export default DeviceToken;
